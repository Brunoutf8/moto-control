# Moto Control

Controle de parcelas de uma compra de motocicleta. Site estatico, sem servidor e sem banco pago: os dados ficam no IndexedDB do proprio navegador.

## Site online

Publicado com GitHub Pages (gratuito). Os dados ficam somente no navegador em que foram registrados; use Backup para exportar.

## Uso local (Python)

O modulo `database.py` e uma persistencia independente em SQLite, sem interface.

```bat
python database.py
python -m unittest -v test_database.py
```

O banco padrao e `moto_control.sqlite3`. Reabra com:

```python
from database import MotoDatabase

db = MotoDatabase("moto_control.sqlite3")
print(db.summary())
db.close()
```

Todos os valores monetarios sao inteiros em centavos. O estado inicial possui natureza
"compra e venda parcelada", 19 parcelas de 625 centavos, total de 11875 centavos,
vencimento dia 20 e a primeira parcela paga na data de inicializacao.

Use `add_payment(numero, valor_centavos)` para confirmar uma parcela. Uma parcela nao pode
ter dois pagamentos confirmados. Para corrigir use `correct_payment(numero, ...)`; a versao
anterior fica em `payment_history`. Referencias de recibo sao permanentes e podem ser anexadas
por `add_attachment_reference(...)`.

Pagamento parcial ou excedente fica registrado como recebido sem alterar o acordo ou distribuir
automaticamente o valor. `summary()` e `discrepancies()` mostram a diferenca em centavos.
