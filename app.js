const DB_NAME = "moto-control";
const STORE = "state";
const STATE_KEY = "main";
const ATTACHMENT_STORE = "attachments";

const state = {
  agreement: null,
  payments: [],
  history: [],
};

function todayISO() {
  const now = new Date();
  const offset = now.getTimezoneOffset();
  return new Date(now.getTime() - offset * 60000).toISOString().slice(0, 10);
}

function nowTime() {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
}

function uid(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function defaultAgreement() {
  const today = new Date();
  const installments = Array.from({ length: 19 }, (_, index) => {
    const number = index + 1;
    const due = new Date(today.getFullYear(), today.getMonth() + index, 20);
    return {
      number,
      dueDate: due.toISOString().slice(0, 10),
      expectedCents: 62500,
    };
  });
  return {
    nature: "Compra e venda de motocicleta parcelada",
    sellerName: "",
    buyerName: "",
    motorcycle: "",
    totalCents: 1187500,
    installmentCount: 19,
    dueDay: 20,
    status: "EM ANDAMENTO",
    installments,
  };
}

function centsToBRL(cents) {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(cents / 100);
}

function brlInputToCents(value) {
  const cents = Math.round(Number(value) * 100);
  return Number.isFinite(cents) ? cents : 0;
}

function dateToBR(dateText) {
  if (!dateText) return "Nao informado";
  const date = new Date(`${dateText}T12:00:00`);
  return new Intl.DateTimeFormat("pt-BR").format(date);
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      if (!db.objectStoreNames.contains(ATTACHMENT_STORE)) db.createObjectStore(ATTACHMENT_STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function readState(db) {
  return new Promise((resolve, reject) => {
    const request = db.transaction(STORE, "readonly").objectStore(STORE).get(STATE_KEY);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}

async function writeState(db, value) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE, "readwrite");
    transaction.objectStore(STORE).put(value, STATE_KEY);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
}

async function saveAttachment(db, file) {
  if (!file) return null;
  const allowed = ["image/jpeg", "image/png", "application/pdf"];
  if (!allowed.includes(file.type)) throw new Error("Use somente JPG, JPEG, PNG ou PDF.");
  if (file.size > 10 * 1024 * 1024) throw new Error("O comprovante deve ter no maximo 10 MB.");
  const id = uid("receipt");
  await new Promise((resolve, reject) => {
    const transaction = db.transaction(ATTACHMENT_STORE, "readwrite");
    transaction.objectStore(ATTACHMENT_STORE).put({
      id,
      name: file.name,
      type: file.type,
      size: file.size,
      blob: file,
      createdAt: new Date().toISOString(),
    }, id);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
  return id;
}

let db;

async function initialize() {
  db = await openDatabase();
  let saved = await readState(db);
  if (!saved) {
    const agreement = defaultAgreement();
    const today = todayISO();
    saved = {
      agreement,
      payments: [{
        id: uid("payment"),
        installmentNumber: 1,
        amountCents: 62500,
        date: today,
        time: nowTime(),
        method: "Inicial",
        notes: "Primeira parcela cadastrada como paga.",
        attachmentId: null,
      }],
      history: [],
    };
    await writeState(db, saved);
  }
  state.agreement = saved.agreement;
  state.payments = saved.payments || [];
  state.history = saved.history || [];
  normalizeAgreement();
  bindEvents();
  renderAll();
}

function normalizeAgreement() {
  if (!state.agreement.installments) {
    state.agreement.installments = defaultAgreement().installments.slice(
      0,
      state.agreement.installmentCount
    );
  }
}

function getPayment(number) {
  return state.payments.find((payment) => payment.installmentNumber === Number(number));
}

function paidCount() {
  return state.payments.length;
}

function totalPaid() {
  return state.payments.reduce((total, payment) => total + payment.amountCents, 0);
}

function remaining() {
  return Math.max(0, state.agreement.totalCents - totalPaid());
}

function progress() {
  return state.agreement.installmentCount
    ? paidCount() / state.agreement.installmentCount
    : 0;
}

function statusForInstallment(installment) {
  if (getPayment(installment.number)) return "Pago";
  if (`${todayISO()}T12:00:00` > `${installment.dueDate}T12:00:00`) return "Atrasado";
  return "Pendente";
}

function nextDue() {
  return state.agreement.installments.find((installment) => !getPayment(installment.number)) || null;
}

function finalPaymentDate() {
  if (!state.payments.length) return null;
  return state.payments.reduce((latest, payment) =>
    payment.date > latest ? payment.date : latest,
  "");
}

function isQuitado() {
  return paidCount() >= state.agreement.installmentCount;
}

function renderAll() {
  renderDashboard();
  renderPayments();
  renderContract();
  renderBackup();
  populateInstallmentOptions();
}

const STATUS = {
  Pago: { label: "Paga", cls: "is-paid" },
  Atrasado: { label: "Atrasada", cls: "is-late" },
  Pendente: { label: "Em aberto", cls: "is-open" },
};

function pad(number) {
  return String(number).padStart(2, "0");
}

function shortDate(dateText) {
  return `${dateText.slice(8, 10)}/${dateText.slice(5, 7)}`;
}

function monthTitle(dateText) {
  const text = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric" })
    .format(new Date(`${dateText}T12:00:00`));
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// Parcela cujo vencimento cai no mes atual; se nao houver, a proxima em aberto.
function currentInstallment() {
  const month = todayISO().slice(0, 7);
  return state.agreement.installments.find((item) => item.dueDate.startsWith(month)) || nextDue();
}

function methodTotals() {
  const totals = new Map();
  for (const payment of state.payments) {
    const name = payment.method || "Não informada";
    const entry = totals.get(name) || { name, count: 0, total: 0 };
    entry.count += 1;
    entry.total += payment.amountCents;
    totals.set(name, entry);
  }
  return [...totals.values()].sort((a, b) => b.total - a.total);
}

function renderDashboard() {
  const agreement = state.agreement;
  const current = currentInstallment();
  const payment = current ? getPayment(current.number) : null;
  const status = current ? statusForInstallment(current) : null;
  const info = status ? STATUS[status] : null;
  const percent = (progress() * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 });

  let monthBlock = `<p class="month-state">Todas as parcelas foram pagas.</p>`;
  if (current) {
    const detail = payment
      ? `${centsToBRL(payment.amountCents)} em ${dateToBR(payment.date)} por ${escapeHTML(payment.method || "--")}`
      : `${status === "Atrasado" ? "venceu" : "vence"} em ${dateToBR(current.dueDate)}`;
    monthBlock = `
      <p class="month-name">${monthTitle(current.dueDate)} · parcela ${pad(current.number)}</p>
      <p class="month-amount num">${centsToBRL(current.expectedCents)}</p>
      <p class="month-state"><span class="state ${info.cls}">${info.label}</span> · ${detail}</p>
      <div class="month-actions">
        ${payment
          ? `<button class="btn-secondary" type="button" data-edit-payment="${current.number}">Editar pagamento</button>`
          : `<button class="btn-primary" type="button" data-new-payment="${current.number}">Registrar pagamento</button>`}
        ${payment?.attachmentId
          ? `<button class="btn-secondary" type="button" data-open-receipt="${payment.attachmentId}">Ver comprovante</button>`
          : ""}
      </div>`;
  }

  const strip = `
    <ol class="strip" aria-label="Parcelas do acordo">
      ${agreement.installments.map((installment, index) => {
        const cell = STATUS[statusForInstallment(installment)];
        const isCurrent = current && installment.number === current.number;
        return `
      <li class="cell ${cell.cls}${isCurrent ? " is-current" : ""}" style="--i:${index}" title="Parcela ${pad(installment.number)}, ${cell.label.toLowerCase()}">
        <span class="cell-n">${pad(installment.number)}</span>
        <span class="cell-d">${shortDate(installment.dueDate)}</span>
      </li>`;
      }).join("")}
    </ol>
    <p class="legend">
      <span><i class="key is-paid"></i>Paga</span>
      <span><i class="key"></i>Em aberto</span>
      <span><i class="key is-late"></i>Atrasada</span>
      <span><i class="key is-current"></i>Mês atual</span>
    </p>`;

  const figures = `
    <dl class="figures">
      <div class="figure"><dt>Total pago</dt><dd class="num">${centsToBRL(totalPaid())}</dd></div>
      <div class="figure"><dt>Saldo restante</dt><dd class="num">${centsToBRL(remaining())}</dd></div>
      <div class="figure"><dt>Parcelas pagas</dt><dd class="num">${paidCount()} de ${agreement.installmentCount}</dd></div>
      <div class="figure"><dt>Quitação</dt><dd class="num">${percent}%</dd></div>
    </dl>`;

  document.getElementById("dashboardView").innerHTML = `
    <div class="month">${monthBlock}</div>
    ${strip}
    ${figures}`;
}

function renderPayments() {
  const totals = methodTotals();
  const largest = Math.max(1, ...totals.map((entry) => entry.total));
  const methods = totals.length
    ? totals.map((entry) => `
      <div class="method">
        <span>${escapeHTML(entry.name)}</span>
        <div class="method-bar"><span style="width:${(entry.total / largest) * 100}%"></span></div>
        <span class="method-value">${entry.count} ${entry.count === 1 ? "parcela" : "parcelas"} · ${centsToBRL(entry.total)}</span>
      </div>`).join("")
    : `<p class="empty">Nenhum pagamento confirmado.</p>`;

  document.getElementById("paymentsView").innerHTML = `
    <h2 class="heading">Parcelas</h2>
    <h3 class="subheading">Formas de pagamento</h3>
    <div class="methods">${methods}</div>
    <h3 class="subheading">Todas as parcelas</h3>
    <div class="ledger-wrap">
      <table class="ledger">
        <thead>
          <tr>
            <th>Parcela</th>
            <th>Vencimento</th>
            <th>Previsto</th>
            <th>Pago</th>
            <th>Forma</th>
            <th>Data do pagamento</th>
            <th>Situação</th>
            <th>Comprovante</th>
            <th></th>
          </tr>
        </thead>
        <tbody>${state.agreement.installments.map(installmentRow).join("")}</tbody>
      </table>
    </div>`;
}

function installmentRow(installment) {
  const payment = getPayment(installment.number);
  const info = STATUS[statusForInstallment(installment)];
  const difference = payment ? payment.amountCents - installment.expectedCents : 0;
  const paidCell = payment
    ? `<span class="num">${centsToBRL(payment.amountCents)}</span>${difference
      ? `<span class="diff">${difference > 0 ? "Excede" : "Abaixo"} em ${centsToBRL(Math.abs(difference))}</span>`
      : ""}`
    : `<span class="muted">--</span>`;
  const receiptCell = payment?.attachmentId
    ? `<button class="link" type="button" data-open-receipt="${payment.attachmentId}">Abrir</button>`
    : `<span class="muted">Sem arquivo</span>`;
  const action = payment
    ? `<button class="btn-secondary" type="button" data-edit-payment="${installment.number}">Editar</button>`
    : `<button class="btn-secondary" type="button" data-new-payment="${installment.number}">Registrar</button>`;

  return `
    <tr>
      <td class="num">${pad(installment.number)}</td>
      <td>${dateToBR(installment.dueDate)}</td>
      <td class="num">${centsToBRL(installment.expectedCents)}</td>
      <td>${paidCell}</td>
      <td>${payment ? escapeHTML(payment.method || "--") : `<span class="muted">--</span>`}</td>
      <td>${payment ? escapeHTML(`${dateToBR(payment.date)} ${payment.time || ""}`.trim()) : `<span class="muted">--</span>`}</td>
      <td><span class="state ${info.cls}">${info.label}</span></td>
      <td>${receiptCell}</td>
      <td class="right">${action}</td>
    </tr>`;
}

function renderContract() {
  const agreement = state.agreement;
  document.getElementById("contractView").innerHTML = `
    <h2 class="heading">Acordo</h2>
    <form id="contractForm" class="panel" style="max-width:48rem">
      <div class="grid-2">
        ${contractField("buyerName", "Comprador", agreement.buyerName)}
        ${contractField("sellerName", "Vendedor", agreement.sellerName)}
        ${contractField("motorcycle", "Identificação da motocicleta", agreement.motorcycle)}
        ${contractField("nature", "Natureza da negociação", agreement.nature, true)}
        ${contractNumberField("total", "Valor total negociado", agreement.totalCents / 100)}
        ${contractNumberField("count", "Quantidade de parcelas", agreement.installmentCount)}
        ${contractNumberField("dueDay", "Dia de vencimento", agreement.dueDay)}
      </div>
      <div style="margin-top:20px">
        <label class="label" for="contractNotes">Observações</label>
        <textarea id="contractNotes" class="field" rows="4">${escapeHTML(agreement.notes || "")}</textarea>
      </div>
      <p class="note" style="margin-top:20px">
        Esta negociação se refere a compra e venda de motocicleta mediante pagamento parcelado. O sistema não substitui contrato ou recibo formal assinado.
      </p>
      <div class="form-actions">
        <button type="submit" class="btn-primary">Salvar acordo</button>
      </div>
    </form>
  `;
}

function contractField(id, label, value, disabled = false) {
  return `<div><label class="label" for="${id}">${label}</label><input id="${id}" class="field" value="${escapeHTML(value || "")}" ${disabled ? "disabled" : ""}></div>`;
}

function contractNumberField(id, label, value) {
  return `<div><label class="label" for="${id}">${label}</label><input id="${id}" class="field" type="number" min="1" step="${id === "total" ? "0.01" : "1"}" value="${value}"></div>`;
}

function renderBackup() {
  document.getElementById("backupView").innerHTML = `
    <h2 class="heading">Backup</h2>
    <div class="backup-grid">
      <section class="panel">
        <h3>Exportar backup</h3>
        <p>Inclui acordo, pagamentos, histórico e comprovantes armazenados.</p>
        <button id="exportBackup" class="btn-primary" type="button">Baixar backup</button>
      </section>
      <section class="panel">
        <h3>Restaurar backup</h3>
        <p>A restauração substitui os dados atuais depois de confirmação.</p>
        <input id="restoreFile" class="field" type="file" accept=".json,application/json">
        <button id="restoreBackup" class="btn-secondary" type="button">Restaurar dados</button>
      </section>
    </div>
  `;
}

function populateInstallmentOptions(selectedNumber) {
  const select = document.getElementById("installmentNumber");
  if (!select) return;
  const options = state.agreement.installments.map((installment) => {
    const payment = getPayment(installment.number);
    const label = `Parcela ${String(installment.number).padStart(2, "0")} - ${statusForInstallment(installment)} - ${centsToBRL(installment.expectedCents)}`;
    return `<option value="${installment.number}" ${payment ? "disabled" : ""}>${label}</option>`;
  }).join("");
  select.innerHTML = options;
  if (selectedNumber) select.value = String(selectedNumber);
  const next = nextDue();
  if (!selectedNumber && next) select.value = String(next.number);
  updatePaymentWarning();
}

async function getAttachment(id) {
  return new Promise((resolve, reject) => {
    const request = db.transaction(ATTACHMENT_STORE, "readonly").objectStore(ATTACHMENT_STORE).get(id);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}

async function openReceipt(id) {
  const attachment = await getAttachment(id);
  if (!attachment) {
    showToast("Comprovante nao encontrado.", "danger");
    return;
  }
  const url = URL.createObjectURL(attachment.blob);
  window.open(url, "_blank", "noopener,noreferrer");
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function bindEvents() {
  document.querySelectorAll("[data-view]").forEach((button) => {
    button.addEventListener("click", () => switchView(button.dataset.view));
  });

  document.getElementById("headerAddPayment").addEventListener("click", () => openPaymentModal());
  document.querySelectorAll(".modal-backdrop").forEach((button) => {
    button.addEventListener("click", closePaymentModal);
  });

  document.getElementById("paymentForm").addEventListener("submit", savePayment);
  document.getElementById("installmentNumber").addEventListener("change", updatePaymentWarning);
  document.getElementById("amountPaid").addEventListener("input", updatePaymentWarning);

  document.addEventListener("click", (event) => {
    const edit = event.target.closest("[data-edit-payment]");
    if (edit) openPaymentModal(Number(edit.dataset.editPayment));
    const create = event.target.closest("[data-new-payment]");
    if (create) openPaymentModal(Number(create.dataset.newPayment));
    const receipt = event.target.closest("[data-open-receipt]");
    if (receipt) openReceipt(receipt.dataset.openReceipt);
  });

  document.addEventListener("submit", (event) => {
    if (event.target.id === "contractForm") {
      event.preventDefault();
      saveContract();
    }
  });
  document.addEventListener("click", (event) => {
    if (event.target.closest("#exportBackup")) exportBackup();
    if (event.target.closest("#restoreBackup")) restoreBackup();
  });
}

function switchView(viewName) {
  document.querySelectorAll("[data-section]").forEach((section) => {
    section.classList.toggle("hidden", section.dataset.section !== viewName);
  });
  document.querySelectorAll("[data-view]").forEach((button) => {
    button.classList.toggle("active", button.dataset.view === viewName);
  });
}

function openPaymentModal(paymentNumber) {
  const payment = paymentNumber ? getPayment(paymentNumber) : null;
  const installment = state.agreement.installments.find((item) => item.number === (paymentNumber || nextDue()?.number));
  populateInstallmentOptions(paymentNumber);
  document.getElementById("paymentModalTitle").textContent = payment ? "Editar pagamento" : "Novo pagamento";
  document.getElementById("paymentId").value = payment?.id || "";
  document.getElementById("amountPaid").value = payment
    ? (payment.amountCents / 100).toFixed(2)
    : (installment ? (installment.expectedCents / 100).toFixed(2) : "");
  document.getElementById("paymentDate").value = payment?.date || todayISO();
  document.getElementById("paymentTime").value = payment?.time || nowTime();
  // Mantem a forma gravada mesmo que nao esteja na lista atual (ex.: "Inicial").
  const method = document.getElementById("paymentMethod");
  if (payment?.method && ![...method.options].some((option) => option.value === payment.method)) {
    method.add(new Option(payment.method, payment.method));
  }
  method.value = payment?.method || "PIX";
  document.getElementById("paymentNotes").value = payment?.notes || "";
  document.getElementById("receiptFile").value = "";
  if (paymentNumber) document.getElementById("installmentNumber").value = String(paymentNumber);
  updatePaymentWarning();
  const modal = document.getElementById("paymentModal");
  modal.classList.remove("hidden");
  modal.classList.add("flex");
}

function closePaymentModal() {
  const modal = document.getElementById("paymentModal");
  modal.classList.add("hidden");
  modal.classList.remove("flex");
}

function updatePaymentWarning() {
  const number = Number(document.getElementById("installmentNumber").value);
  const amount = brlInputToCents(document.getElementById("amountPaid").value);
  const installment = state.agreement.installments.find((item) => item.number === number);
  const warning = document.getElementById("paymentWarning");
  if (!warning || !installment) return;
  const difference = amount - installment.expectedCents;
  if (amount > 0 && difference !== 0) {
    warning.classList.remove("hidden");
    warning.textContent = difference > 0
      ? `O valor excede o previsto em ${centsToBRL(difference)}. O excedente nao sera distribuido automaticamente.`
      : `O valor esta ${centsToBRL(Math.abs(difference))} abaixo do previsto.`;
  } else {
    warning.classList.add("hidden");
  }
}

async function savePayment(event) {
  event.preventDefault();
  const installmentNumber = Number(document.getElementById("installmentNumber").value);
  const existing = getPayment(installmentNumber);
  const editingId = document.getElementById("paymentId").value;
  if (existing && existing.id !== editingId) {
    showToast("Esta parcela ja possui um pagamento confirmado.", "danger");
    return;
  }

  const amountCents = brlInputToCents(document.getElementById("amountPaid").value);
  if (amountCents <= 0) {
    showToast("Informe um valor maior que zero.", "danger");
    return;
  }

  try {
    const file = document.getElementById("receiptFile").files[0];
    const attachmentId = file
      ? await saveAttachment(db, file)
      : existing?.attachmentId || null;
    if (existing) {
      const snapshot = { ...existing };
      snapshot.correctedAt = new Date().toISOString();
      state.history.push(snapshot);
      Object.assign(existing, {
        amountCents,
        date: document.getElementById("paymentDate").value,
        time: document.getElementById("paymentTime").value,
        method: document.getElementById("paymentMethod").value,
        notes: document.getElementById("paymentNotes").value.trim(),
        attachmentId,
        updatedAt: new Date().toISOString(),
      });
    } else {
      state.payments.push({
        id: uid("payment"),
        installmentNumber,
        amountCents,
        date: document.getElementById("paymentDate").value,
        time: document.getElementById("paymentTime").value,
        method: document.getElementById("paymentMethod").value,
        notes: document.getElementById("paymentNotes").value.trim(),
        attachmentId,
        createdAt: new Date().toISOString(),
      });
    }
    await writeState(db, state);
    closePaymentModal();
    renderAll();
    showToast(existing ? "Pagamento corrigido. Historico preservado." : "Pagamento registrado.");
  } catch (error) {
    showToast(error.message || "Nao foi possivel salvar o pagamento.", "danger");
  }
}

async function saveContract() {
  const total = brlInputToCents(document.getElementById("total").value);
  const count = Number(document.getElementById("count").value);
  const dueDay = Number(document.getElementById("dueDay").value);
  if (total < 0 || count < 1 || dueDay < 1 || dueDay > 28) {
    showToast("Revise valor, quantidade de parcelas e dia de vencimento.", "danger");
    return;
  }

  const oldCount = state.agreement.installmentCount;
  state.agreement.buyerName = document.getElementById("buyerName").value.trim();
  state.agreement.sellerName = document.getElementById("sellerName").value.trim();
  state.agreement.motorcycle = document.getElementById("motorcycle").value.trim();
  state.agreement.totalCents = total;
  state.agreement.installmentCount = count;
  state.agreement.dueDay = dueDay;
  state.agreement.notes = document.getElementById("contractNotes").value.trim();

  if (count > oldCount) {
    const base = state.agreement.installments[0]
      ? new Date(`${state.agreement.installments[0].dueDate}T12:00:00`)
      : new Date();
    for (let number = oldCount + 1; number <= count; number++) {
      const due = new Date(base.getFullYear(), base.getMonth() + number - 1, dueDay);
      state.agreement.installments.push({
        number,
        dueDate: todayFromParts(due),
        expectedCents: 62500,
      });
    }
  } else if (count < oldCount) {
    const removable = state.agreement.installments.filter((item) =>
      item.number > count && !getPayment(item.number)
    );
    const removableNumbers = new Set(removable.map((item) => item.number));
    state.agreement.installments = state.agreement.installments.filter((item) =>
      !removableNumbers.has(item.number)
    );
  }

  state.agreement.installments.forEach((installment) => {
    const due = new Date(`${installment.dueDate}T12:00:00`);
    due.setDate(dueDay);
    installment.dueDate = todayFromParts(due);
  });

  await writeState(db, state);
  renderAll();
  showToast("Acordo atualizado.");
}

function todayFromParts(date) {
  const offset = date.getTimezoneOffset();
  return new Date(date.getTime() - offset * 60000).toISOString().slice(0, 10);
}

async function exportBackup() {
  const payload = {
    version: 1,
    exportedAt: new Date().toISOString(),
    state,
    attachments: [],
  };
  const ids = [...new Set(state.payments.map((payment) => payment.attachmentId).filter(Boolean))];
  for (const id of ids) {
    const attachment = await getAttachment(id);
    if (!attachment) continue;
    payload.attachments.push({
      id,
      name: attachment.name,
      type: attachment.type,
      size: attachment.size,
      data: await blobToBase64(attachment.blob),
    });
  }
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `moto-control-backup-${todayISO()}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast("Backup exportado.");
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function restoreBackup() {
  const file = document.getElementById("restoreFile").files[0];
  if (!file) {
    showToast("Selecione o arquivo de backup.", "danger");
    return;
  }
  if (!window.confirm("Restaurar este backup substituira os dados atuais e nao podera ser desfeito automaticamente. Continuar?")) {
    return;
  }
  try {
    const payload = JSON.parse(await file.text());
    if (!payload.state?.agreement || !Array.isArray(payload.state.payments)) {
      throw new Error("Arquivo de backup invalido.");
    }
    state.agreement = payload.state.agreement;
    state.payments = payload.state.payments;
    state.history = payload.state.history || [];
    for (const attachment of payload.attachments || []) {
      const blob = await base64ToBlob(attachment.data, attachment.type);
      await saveRawAttachment(db, {
        id: attachment.id,
        name: attachment.name,
        type: attachment.type,
        size: attachment.size,
        blob,
        createdAt: new Date().toISOString(),
      });
    }
    await writeState(db, state);
    normalizeAgreement();
    renderAll();
    showToast("Backup restaurado.");
  } catch (error) {
    showToast(error.message || "Nao foi possivel restaurar o backup.", "danger");
  }
}

async function saveRawAttachment(dbHandle, attachment) {
  return new Promise((resolve, reject) => {
    const transaction = dbHandle.transaction(ATTACHMENT_STORE, "readwrite");
    transaction.objectStore(ATTACHMENT_STORE).put(attachment, attachment.id);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
}

async function base64ToBlob(dataUrl, type) {
  const response = await fetch(dataUrl);
  return new Blob([await response.arrayBuffer()], { type });
}

function escapeHTML(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function showToast(message, tone = "success") {
  const toast = document.getElementById("toast");
  toast.textContent = message;
  toast.classList.remove("hidden");
  toast.classList.toggle("is-danger", tone === "danger");
  clearTimeout(showToast.timeout);
  showToast.timeout = setTimeout(() => toast.classList.add("hidden"), 3500);
}

initialize().catch((error) => {
  document.body.innerHTML = `<main class="page"><section class="panel" style="max-width:36rem"><h1 class="heading">Não foi possível iniciar o sistema</h1><p>${escapeHTML(error.message)}</p></section></main>`;
});
