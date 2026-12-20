import os
import unittest
from datetime import date, timedelta

from database import (
    AttachmentNotFoundError,
    DuplicatePaymentError,
    MotoDatabase,
)


class MotoDatabaseTests(unittest.TestCase):
    def setUp(self):
        self.path = "test_moto_control.sqlite3"
        if os.path.exists(self.path):
            os.remove(self.path)
        self.db = MotoDatabase(self.path)

    def tearDown(self):
        self.db.close()
        if os.path.exists(self.path):
            os.remove(self.path)

    def test_initial_state(self):
        agreement = self.db.get_agreement()
        self.assertEqual(agreement["nature"], "compra e venda parcelada")
        self.assertEqual(agreement["total_cents"], 11875)
        self.assertEqual(agreement["installment_count"], 19)
        installments = self.db.get_installments()
        self.assertEqual(len(installments), 19)
        self.assertEqual(installments[0]["status"], "paid")
        self.assertEqual([i["status"] for i in installments[1:]], ["pending"] * 18)
        self.assertEqual(self.db.total_paid(), 625)
        self.assertEqual(self.db.remaining(), 11250)
        self.assertFalse(self.db.quitado())

    def test_add_payment_and_duplicate(self):
        payment_id = self.db.add_payment(2, 625, payment_method="pix")
        self.assertGreater(payment_id, 0)
        self.assertEqual(self.db.paid_count(), 2)
        with self.assertRaises(DuplicatePaymentError):
            self.db.add_payment(2, 625)

    def test_correction_history_and_attachment_preservation(self):
        ref1 = self.db.add_attachment_reference("receipt-1.pdf", "pdf", "receipt-1.pdf")
        ref2 = self.db.add_attachment_reference("receipt-2.jpg", "image", "receipt-2.jpg")
        self.db.correct_payment(
            1,
            amount_cents=600,
            attachment_reference_id=ref1,
            correction_reason="digitacao",
        )
        history = self.db.get_payment_history(1)
        self.assertEqual(len(history), 1)
        self.assertEqual(history[0]["amount_cents"], 625)
        self.assertIsNone(history[0]["attachment_reference_id"])

        self.db.correct_payment(1, amount_cents=650, attachment_reference_id=ref2)
        payments = self.db.get_payments()
        first = next(p for p in payments if p["installment_number"] == 1)
        self.assertEqual(first["attachment_reference_id"], ref2)
        history = self.db.get_payment_history(1)
        self.assertEqual(len(history), 2)

        # No attachment operation deletes the old receipt row.
        current = self.db.correct_payment(1, amount_cents=650)
        self.assertGreater(current, 0)
        remaining = self.db.connection.execute(
            "SELECT COUNT(*) AS count FROM attachment_reference"
        ).fetchone()["count"]
        self.assertEqual(remaining, 2)

    def test_reopen_persistence(self):
        self.db.add_payment(3, 625)
        self.db.close()
        reopened = MotoDatabase(self.path)
        try:
            self.assertEqual(reopened.paid_count(), 2)
            self.assertEqual(reopened.total_paid(), 1250)
        finally:
            reopened.close()
            self.db = reopened

    def test_agreement_edit_does_not_change_payments(self):
        before = self.db.get_payments()
        self.db.update_agreement(total_cents=20000, installment_count=24)
        after = self.db.get_payments()
        self.assertEqual(before, after)
        agreement = self.db.get_agreement()
        self.assertEqual(agreement["total_cents"], 20000)
        self.assertEqual(agreement["installment_count"], 24)
        self.assertEqual(len(self.db.get_installments()), 24)

        installments = self.db.get_installments()
        self.assertNotEqual(installments[19]["due_date"], installments[18]["due_date"])

        self.db.update_agreement(installment_count=12)
        remaining = self.db.get_installments()
        self.assertEqual(len(remaining), 12)
        self.assertEqual([row["number"] for row in remaining], list(range(1, 13)))

    def test_partial_excess_and_final_state(self):
        self.db.correct_payment(1, amount_cents=500)
        self.db.add_payment(2, 700)
        discrepancies = self.db.discrepancies()
        self.assertEqual(len(discrepancies), 2)
        self.assertEqual(discrepancies[0]["difference_cents"], -125)
        self.assertEqual(discrepancies[1]["difference_cents"], 75)

        for number in range(3, 20):
            self.db.add_payment(number, 625)
        self.assertEqual(self.db.paid_count(), 19)
        self.assertTrue(self.db.quitado())
        self.assertEqual(self.db.status(), "quitado")
        self.assertIsNotNone(self.db.final_payment_date())

    def test_missing_attachment_is_rejected(self):
        with self.assertRaises(AttachmentNotFoundError):
            self.db.add_payment(2, 625, attachment_reference_id=999)


if __name__ == "__main__":
    unittest.main()
