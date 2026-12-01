# Ba2y الباقي: no change? Take it on Ba2y

When a shop has no small change, the cashier sends it to the customer's phone with a QR code. The customer can spend it at any Ba2y shop, send it to a friend, save it, or donate it.

Ba2y is a university Marketing Management project. It was first called "Fakka" and was renamed because a 2016 startup already used that name.

This repo has:
- **A website** (`index.html`): a bilingual Arabic/English landing page with the problem, evidence, how it works, shops vs customers, FAQ, and a waitlist.
- **A working app** (`app/`): a real-time wallet. The money is fake, but every transfer is real: balances change on every phone instantly, and every transaction records where it came from and where it went.

**To make it live, follow [SETUP.md](SETUP.md)** (about 10 minutes, free).

## What the app does

| Customer | Shop | Charity |
|---|---|---|
| Collect change by scanning a shop's QR | **Give change**: type the amount, show a QR, and see "Mona collected EGP 2" live | Receives donations |
| Send money to friends by phone number or QR | Or send change straight to a customer's number | Donation QR code |
| Pay shops from the balance | Shop QR so customers can pay | |
| Donate to a charity | Today's totals: change given and payments received | |
| Savings jar (move money in and out) | Top up the float with test money | |

**For everyone:**
- Live activity list with a notification when money arrives. Tap any item to see **From → To**, amount, type, exact time and a reference number.
- Log in on any phone with **mobile number + 6-digit PIN**.
- Arabic (Egyptian, right-to-left) and English, dark mode, installable on the home screen.

Starting test money: customers get **EGP 10**, shops **EGP 500**. Change is limited to **EGP 20** per transaction.

## How it's built
- Plain HTML, CSS and JavaScript, with no build step. The site is hosted on GitHub Pages.
- **Firebase Authentication** handles phone + PIN accounts, and **Cloud Firestore** is the live database.
- **[`firestore.rules`](firestore.rules)** enforces the money logic on the server:
  - A balance can only change together with a brand-new transaction record.
  - The sender loses exactly what the receiver gains, and nobody can go below zero.
  - Only the people involved can read a transaction.
  - A shop's QR change can be collected only once.

| Path | What it is |
|---|---|
| `index.html`, `assets/` | Website, shared design tokens (Ba2y palette 1: royal blue / light pink / yellow), translations |
| `app/` | The wallet app (`app.js` holds the logic, `strings.js` the copy) |
| `firebase-config.js` | Where your Firebase keys go (see SETUP.md) |
| `firestore.rules` | Database security rules |
| `tests/rules.test.mjs` | 32 automated checks that the rules block cheating |

### Changing the colours
All colours are defined at the top of `assets/base.css`. To switch to palette 2 (burgundy), change `--pink` to `#7A1E3A` and adjust where it's used. The brief warns against putting burgundy directly on blue.

## Run the tests
Needs Node.js and Java:
```bash
npm install
npm test
```
This starts a local copy of the database and tries 32 legitimate and malicious actions. Examples include overspending, faking a sender, adding money without a transaction, and collecting the same change twice.

## Prototype limits
The money is test money. Before a real launch you would need:
- a licensed payment partner, since e-wallets are regulated in Egypt
- SMS verification of phone numbers and a PIN reset
- cash-out to banks and mobile wallets
- a check of the Ba2y name against app stores and Egypt's trademark register
