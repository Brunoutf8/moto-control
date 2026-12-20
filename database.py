"""Nucleo de persistencia local para controle de parcelas."""

from __future__ import annotations

import sqlite3
from datetime import date, datetime
from pathlib import Path
from typing import Iterable, Optional


class MotoControlError(Exception):
    pass


class DuplicatePaymentError(MotoControlError):
    pass


class InvalidAmountError(MotoControlError):
    pass


class InvalidInstallmentError(MotoControlError):
    pass


class AttachmentNotFoundError(MotoControlError):
    pass


def _iso(value: date | datetime | str | None) -> Optional[str]:
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.date().isoformat()
    if isinstance(value, date):
        return value.isoformat()
    text = str(value).strip()
    if not text:
        raise ValueError("date cannot be empty")
    return date.fromisoformat(text[:10]).isoformat()


def _add_months(base: date, offset: int) -> date:
    month_index = base.year * 12 + base.month - 1 + offset
    year, month0 = divmod(month_index, 12)
    month = month0 + 1
    return date(year, month, base.day)


def _validate_cents(value: int, name: str = "amount") -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise InvalidAmountError(f"{name} must be an integer number of cents")
    if value < 0:
        raise InvalidAmountError(f"{name} cannot be negative")
    return value


class MotoDatabase:
    """SQLite store. All public monetary values are integer cents."""

    def __init__(self, database: str | Path = "moto_control.sqlite3", initialize_default: bool = True):
        self.database = str(database)
        self.connection = sqlite3.connect(
            self.database,
            timeout=30,
            isolation_level=None,
        )
        self.connection.row_factory = sqlite3.Row
        self.connection.execute("PRAGMA foreign_keys = ON")
        self.connection.execute("PRAGMA busy_timeout = 30000")
        self._initialize_schema(initialize_default)

    def close(self) -> None:
        self.connection.close()

    def __enter__(self) -> "MotoDatabase":
        return self

    def __exit__(self, exc_type, exc, traceback) -> None:
        self.close()

    def _initialize_schema(self, initialize_default: bool) -> None:
        try:
            self.connection.executescript(
                """
                BEGIN IMMEDIATE;

                CREATE TABLE IF NOT EXISTS agreement (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    nature TEXT NOT NULL,
                    total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
                    installment_count INTEGER NOT NULL CHECK (installment_count > 0),
                    due_day INTEGER NOT NULL CHECK (due_day BETWEEN 1 AND 28),
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS installment (
                    id INTEGER PRIMARY KEY,
                    agreement_id INTEGER NOT NULL,
                    number INTEGER NOT NULL CHECK (number > 0),
                    due_date TEXT NOT NULL,
                    expected_cents INTEGER NOT NULL CHECK (expected_cents >= 0),
                    status TEXT NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending', 'paid')),
                    UNIQUE (agreement_id, number),
                    FOREIGN KEY (agreement_id) REFERENCES agreement(id)
                        ON DELETE RESTRICT
                );

                CREATE TABLE IF NOT EXISTS payment (
                    id INTEGER PRIMARY KEY,
                    installment_id INTEGER NOT NULL UNIQUE,
                    amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
                    paid_at TEXT NOT NULL,
                    payment_method TEXT,
                    notes TEXT,
                    attachment_reference_id INTEGER,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    FOREIGN KEY (installment_id) REFERENCES installment(id)
                        ON DELETE RESTRICT,
                    FOREIGN KEY (attachment_reference_id) REFERENCES attachment_reference(id)
                        ON DELETE RESTRICT
                );

                CREATE TABLE IF NOT EXISTS payment_history (
                    id INTEGER PRIMARY KEY,
                    payment_id INTEGER NOT NULL,
                    amount_cents INTEGER NOT NULL,
                    paid_at TEXT NOT NULL,
                    payment_method TEXT,
                    notes TEXT,
                    attachment_reference_id INTEGER,
                    corrected_at TEXT NOT NULL,
                    correction_reason TEXT,
                    FOREIGN KEY (payment_id) REFERENCES payment(id)
                        ON DELETE CASCADE,
                    FOREIGN KEY (attachment_reference_id) REFERENCES attachment_reference(id)
                        ON DELETE RESTRICT
                );

                CREATE TABLE IF NOT EXISTS attachment_reference (
                    id INTEGER PRIMARY KEY,
                    reference TEXT NOT NULL,
                    kind TEXT,
                    original_name TEXT,
                    created_at TEXT NOT NULL,
                    UNIQUE (reference)
                );

                CREATE TABLE IF NOT EXISTS schema_metadata (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );

                CREATE UNIQUE INDEX IF NOT EXISTS ux_payment_confirmed_installment
                    ON payment(installment_id);

                CREATE TRIGGER IF NOT EXISTS trg_payment_history_before_update
                BEFORE UPDATE ON payment
                BEGIN
                    INSERT INTO payment_history (
                        payment_id, amount_cents, paid_at, payment_method, notes,
                        attachment_reference_id, corrected_at, correction_reason
                    ) VALUES (
                        OLD.id, OLD.amount_cents, OLD.paid_at, OLD.payment_method, OLD.notes,
                        OLD.attachment_reference_id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
                        'payment correction'
                    );
                END;
                
                COMMIT;
                """
            )
            self.connection.execute("BEGIN IMMEDIATE")
            self.connection.execute(
                "INSERT OR IGNORE INTO schema_metadata(key, value) VALUES (?, ?)",
                ("schema_version", "1"),
            )

            existing = self.connection.execute(
                "SELECT id FROM agreement WHERE id = 1"
            ).fetchone()
            if initialize_default and existing is None:
                self._create_default_agreement()
            self.connection.execute("COMMIT")
        except Exception:
            if self.connection.in_transaction:
                self.connection.execute("ROLLBACK")
            raise

    def _create_default_agreement(self) -> None:
        today = date.today()
        stamp = datetime.now().isoformat(timespec="seconds")
        due_day = 20
        self.connection.execute(
            """
            INSERT INTO agreement
                (id, nature, total_cents, installment_count, due_day, created_at, updated_at)
            VALUES (1, ?, ?, ?, ?, ?, ?)
            """,
            ("compra e venda parcelada", 11875, 19, due_day, stamp, stamp),
        )

        first_due = date(today.year, today.month, due_day)
        for number in range(1, 20):
            due = _add_months(first_due, number - 1)
            self.connection.execute(
                """
                INSERT INTO installment
                    (agreement_id, number, due_date, expected_cents, status)
                VALUES (1, ?, ?, 625, ?)
                """,
                (number, due.isoformat(), "paid" if number == 1 else "pending"),
            )

        first = self.connection.execute(
            "SELECT id FROM installment WHERE agreement_id = 1 AND number = 1"
        ).fetchone()
        self.connection.execute(
            """
            INSERT INTO payment
                (installment_id, amount_cents, paid_at, payment_method, notes,
                 attachment_reference_id, created_at, updated_at)
            VALUES (?, 625, ?, 'initial', 'primeira parcela inicial', NULL, ?, ?)
            """,
            (first["id"], today.isoformat(), stamp, stamp),
        )

    def add_attachment_reference(
        self,
        reference: str,
        kind: Optional[str] = None,
        original_name: Optional[str] = None,
    ) -> int:
        reference = reference.strip()
        if not reference:
            raise AttachmentNotFoundError("attachment reference cannot be empty")
        stamp = datetime.now().isoformat(timespec="seconds")
        self.connection.execute("BEGIN IMMEDIATE")
        try:
            cur = self.connection.execute(
                """
                INSERT INTO attachment_reference(reference, kind, original_name, created_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(reference) DO UPDATE SET
                    kind = COALESCE(excluded.kind, attachment_reference.kind),
                    original_name = COALESCE(excluded.original_name, attachment_reference.original_name)
                """,
                (reference, kind, original_name, stamp),
            )
            row = self.connection.execute(
                "SELECT id FROM attachment_reference WHERE reference = ?", (reference,)
            ).fetchone()
            self.connection.execute("COMMIT")
            return row["id"]
        except Exception:
            self.connection.execute("ROLLBACK")
            raise

    def get_agreement(self) -> dict:
        row = self.connection.execute(
            "SELECT * FROM agreement WHERE id = 1"
        ).fetchone()
        if row is None:
            return {}
        return dict(row)

    def get_installments(self) -> list[dict]:
        rows = self.connection.execute(
            """
            SELECT i.*, p.id AS payment_id, p.amount_cents AS paid_cents,
                   p.paid_at, p.attachment_reference_id
            FROM installment i
            LEFT JOIN payment p ON p.installment_id = i.id
            WHERE i.agreement_id = 1
            ORDER BY i.number
            """
        ).fetchall()
        return [dict(row) for row in rows]

    def get_payments(self) -> list[dict]:
        rows = self.connection.execute(
            """
            SELECT p.*, i.number AS installment_number, i.due_date,
                   i.expected_cents
            FROM payment p
            JOIN installment i ON i.id = p.installment_id
            ORDER BY i.number
            """
        ).fetchall()
        return [dict(row) for row in rows]

    def add_payment(
        self,
        installment_number: int,
        amount_cents: int,
        paid_at: date | datetime | str | None = None,
        payment_method: Optional[str] = None,
        notes: Optional[str] = None,
        attachment_reference_id: Optional[int] = None,
    ) -> int:
        amount_cents = _validate_cents(amount_cents)
        paid_at = _iso(paid_at or date.today())
        stamp = datetime.now().isoformat(timespec="seconds")

        self.connection.execute("BEGIN IMMEDIATE")
        try:
            inst = self.connection.execute(
                """
                SELECT id FROM installment
                WHERE agreement_id = 1 AND number = ?
                """,
                (installment_number,),
            ).fetchone()
            if inst is None:
                raise InvalidInstallmentError(
                    f"installment {installment_number} does not exist"
                )
            existing = self.connection.execute(
                "SELECT id FROM payment WHERE installment_id = ?", (inst["id"],)
            ).fetchone()
            if existing is not None:
                raise DuplicatePaymentError(
                    f"installment {installment_number} already has a confirmed payment"
                )
            if attachment_reference_id is not None:
                ref = self.connection.execute(
                    "SELECT id FROM attachment_reference WHERE id = ?",
                    (attachment_reference_id,),
                ).fetchone()
                if ref is None:
                    raise AttachmentNotFoundError(
                        f"attachment reference {attachment_reference_id} does not exist"
                    )
            cur = self.connection.execute(
                """
                INSERT INTO payment (
                    installment_id, amount_cents, paid_at, payment_method, notes,
                    attachment_reference_id, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    inst["id"], amount_cents, paid_at, payment_method, notes,
                    attachment_reference_id, stamp, stamp,
                ),
            )
            self.connection.execute(
                "UPDATE installment SET status = 'paid' WHERE id = ?",
                (inst["id"],),
            )
            self.connection.execute("COMMIT")
            return cur.lastrowid
        except Exception:
            self.connection.execute("ROLLBACK")
            raise

    def correct_payment(
        self,
        installment_number: int,
        amount_cents: Optional[int] = None,
        paid_at: date | datetime | str | None = None,
        payment_method: Optional[str] = None,
        notes: Optional[str] = None,
        attachment_reference_id: Optional[int] = None,
        correction_reason: Optional[str] = None,
    ) -> int:
        self.connection.execute("BEGIN IMMEDIATE")
        try:
            inst = self.connection.execute(
                "SELECT id FROM installment WHERE agreement_id = 1 AND number = ?",
                (installment_number,),
            ).fetchone()
            if inst is None:
                raise InvalidInstallmentError(
                    f"installment {installment_number} does not exist"
                )
            payment = self.connection.execute(
                "SELECT * FROM payment WHERE installment_id = ?", (inst["id"],)
            ).fetchone()
            if payment is None:
                raise MotoControlError(
                    f"installment {installment_number} has no confirmed payment"
                )

            new_amount = (
                payment["amount_cents"] if amount_cents is None
                else _validate_cents(amount_cents)
            )
            new_paid_at = (
                payment["paid_at"] if paid_at is None else _iso(paid_at)
            )
            new_method = payment["payment_method"] if payment_method is None else payment_method
            new_notes = payment["notes"] if notes is None else notes
            new_attachment = (
                payment["attachment_reference_id"]
                if attachment_reference_id is None
                else attachment_reference_id
            )
            if new_attachment is not None:
                ref = self.connection.execute(
                    "SELECT id FROM attachment_reference WHERE id = ?", (new_attachment,)
                ).fetchone()
                if ref is None:
                    raise AttachmentNotFoundError(
                        f"attachment reference {new_attachment} does not exist"
                    )

            stamp = datetime.now().isoformat(timespec="seconds")
            self.connection.execute(
                """
                UPDATE payment SET
                    amount_cents = ?, paid_at = ?, payment_method = ?,
                    notes = ?, attachment_reference_id = ?, updated_at = ?
                WHERE id = ?
                """,
                (
                    new_amount, new_paid_at, new_method, new_notes,
                    new_attachment, stamp, payment["id"],
                ),
            )
            if correction_reason:
                self.connection.execute(
                    """
                    UPDATE payment_history
                    SET correction_reason = ?
                    WHERE id = (
                        SELECT id FROM payment_history
                        WHERE payment_id = ? ORDER BY id DESC LIMIT 1
                    )
                    """,
                    (correction_reason, payment["id"]),
                )
            self.connection.execute("COMMIT")
            return payment["id"]
        except Exception:
            self.connection.execute("ROLLBACK")
            raise

    def get_payment_history(self, installment_number: int) -> list[dict]:
        rows = self.connection.execute(
            """
            SELECT h.*
            FROM payment_history h
            JOIN payment p ON p.id = h.payment_id
            JOIN installment i ON i.id = p.installment_id
            WHERE i.number = ? AND i.agreement_id = 1
            ORDER BY h.id
            """,
            (installment_number,),
        ).fetchall()
        return [dict(row) for row in rows]

    def update_agreement(
        self,
        *,
        nature: Optional[str] = None,
        total_cents: Optional[int] = None,
        installment_count: Optional[int] = None,
        due_day: Optional[int] = None,
    ) -> dict:
        agreement = self.get_agreement()
        if not agreement:
            raise MotoControlError("agreement is not initialized")
        if total_cents is not None:
            total_cents = _validate_cents(total_cents, "total")
        else:
            total_cents = agreement["total_cents"]
        if installment_count is not None:
            if isinstance(installment_count, bool) or not isinstance(installment_count, int):
                raise MotoControlError("installment_count must be an integer")
            if installment_count <= 0:
                raise MotoControlError("installment_count must be positive")
        else:
            installment_count = agreement["installment_count"]
        if due_day is not None:
            if isinstance(due_day, bool) or not isinstance(due_day, int):
                raise MotoControlError("due_day must be an integer")
            if not 1 <= due_day <= 28:
                raise MotoControlError("due_day must be between 1 and 28")
        else:
            due_day = agreement["due_day"]

        stamp = datetime.now().isoformat(timespec="seconds")
        self.connection.execute("BEGIN IMMEDIATE")
        try:
            self.connection.execute(
                """
                UPDATE agreement SET
                    nature = ?, total_cents = ?, installment_count = ?,
                    due_day = ?, updated_at = ?
                WHERE id = 1
                """,
                (
                    nature if nature is not None else agreement["nature"],
                    total_cents,
                    installment_count,
                    due_day,
                    stamp,
                ),
            )

            existing = self.connection.execute(
                """
                SELECT number, due_date FROM installment
                WHERE agreement_id = 1 ORDER BY number
                """
            ).fetchall()
            max_number = max((row["number"] for row in existing), default=0)
            if due_day != agreement["due_day"]:
                for row in existing:
                    old_due = date.fromisoformat(row["due_date"])
                    new_due = date(old_due.year, old_due.month, due_day)
                    self.connection.execute(
                        "UPDATE installment SET due_date = ? WHERE agreement_id = 1 AND number = ?",
                        (new_due.isoformat(), row["number"]),
                    )

            if installment_count > max_number:
                base_due_row = self.connection.execute(
                    """
                    SELECT due_date FROM installment
                    WHERE agreement_id = 1 ORDER BY number LIMIT 1
                    """
                ).fetchone()
                base_due = (
                    date.fromisoformat(base_due_row["due_date"])
                    if base_due_row
                    else date.today().replace(day=due_day)
                )
                for number in range(max_number + 1, installment_count + 1):
                    due = _add_months(base_due, number - 1)
                    self.connection.execute(
                        """
                        INSERT OR IGNORE INTO installment
                            (agreement_id, number, due_date, expected_cents, status)
                        VALUES (1, ?, ?, 625, 'pending')
                        """,
                        (number, due.isoformat()),
                    )
            elif installment_count < max_number:
                self.connection.execute(
                    """
                    DELETE FROM installment
                    WHERE agreement_id = 1
                      AND number > ?
                      AND id NOT IN (SELECT installment_id FROM payment)
                    """,
                    (installment_count,),
                )
            self.connection.execute("COMMIT")
            return self.get_agreement()
        except Exception:
            self.connection.execute("ROLLBACK")
            raise

    def total_paid(self) -> int:
        row = self.connection.execute(
            "SELECT COALESCE(SUM(amount_cents), 0) AS total FROM payment"
        ).fetchone()
        return int(row["total"])

    def remaining(self) -> int:
        agreement = self.get_agreement()
        return max(0, agreement["total_cents"] - self.total_paid())

    def paid_count(self) -> int:
        row = self.connection.execute("SELECT COUNT(*) AS count FROM payment").fetchone()
        return int(row["count"])

    def progress(self) -> float:
        agreement = self.get_agreement()
        if not agreement:
            return 0.0
        return self.paid_count() / agreement["installment_count"]

    def next_due(self) -> Optional[dict]:
        row = self.connection.execute(
            """
            SELECT i.* FROM installment i
            LEFT JOIN payment p ON p.installment_id = i.id
            WHERE i.agreement_id = 1 AND p.id IS NULL
            ORDER BY i.number LIMIT 1
            """
        ).fetchone()
        return dict(row) if row else None

    def status(self) -> str:
        return "quitado" if self.quitado() else "em andamento"

    def final_payment_date(self) -> Optional[str]:
        row = self.connection.execute(
            """
            SELECT p.paid_at
            FROM payment p
            JOIN installment i ON i.id = p.installment_id
            ORDER BY i.number DESC LIMIT 1
            """
        ).fetchone()
        return row["paid_at"] if row else None

    def final_due_date(self) -> Optional[str]:
        row = self.connection.execute(
            """
            SELECT due_date FROM installment
            WHERE agreement_id = 1
            ORDER BY number DESC LIMIT 1
            """
        ).fetchone()
        return row["due_date"] if row else None

    def quitado(self) -> bool:
        agreement = self.get_agreement()
        return bool(agreement and self.paid_count() >= agreement["installment_count"])

    def discrepancies(self) -> list[dict]:
        rows = self.connection.execute(
            """
            SELECT i.number, i.expected_cents,
                   p.amount_cents AS paid_cents,
                   p.amount_cents - i.expected_cents AS difference_cents
            FROM payment p
            JOIN installment i ON i.id = p.installment_id
            WHERE p.amount_cents != i.expected_cents
            ORDER BY i.number
            """
        ).fetchall()
        return [dict(row) for row in rows]

    def summary(self) -> dict:
        agreement = self.get_agreement()
        return {
            "agreement": agreement,
            "total_paid_cents": self.total_paid(),
            "remaining_cents": self.remaining(),
            "paid_count": self.paid_count(),
            "progress": self.progress(),
            "next_due": self.next_due(),
            "status": self.status(),
            "final_payment_date": self.final_payment_date(),
            "final_due_date": self.final_due_date(),
            "quitado": self.quitado(),
            "discrepancies": self.discrepancies(),
        }


def init_database(
    database: str | Path = "moto_control.sqlite3",
    initialize_default: bool = True,
) -> MotoDatabase:
    return MotoDatabase(database, initialize_default)


if __name__ == "__main__":
    import json

    with init_database() as moto:
        print(json.dumps(moto.summary(), ensure_ascii=False, indent=2))
