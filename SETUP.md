# Connect Ba2y to its free database (about 10 minutes)

Ba2y stores wallets and transactions in **Firebase**, Google's free app database. Once it's connected, money moves between any phones in real time. You only do this once.

You need a Google account. Everything here fits in Firebase's free **Spark** plan, so no credit card is needed.

---

## 1. Create the Firebase project
1. Go to **https://console.firebase.google.com** and sign in.
2. Click **Create a project** (or **Add project**).
3. Name it `ba2y` and click **Continue**.
4. Turn **Google Analytics off**, since you don't need it, then click **Create project**.
5. When it's ready, click **Continue**.

## 2. Turn on log-in by phone number + PIN
Ba2y logs people in with their mobile number and a 6-digit PIN. Behind the scenes this uses Firebase's "Email/Password" sign-in, so no real email is ever sent.

1. In the left menu, open **Build → Authentication** and click **Get started**.
2. On the **Sign-in method** tab, click **Email/Password**.
3. Switch on the **first** toggle only (Email/Password) and click **Save**.

## 3. Create the database
1. In the left menu, open **Build → Firestore Database** and click **Create database**.
2. Pick a location close to Egypt, for example **europe-west1 (Belgium)**, then click **Next**.
3. Choose **Start in production mode** and click **Create**.

## 4. Paste the security rules
The rules are what stop anyone from creating money or touching someone else's wallet.

1. Still in Firestore Database, open the **Rules** tab.
2. Delete everything in the editor.
3. Open [`firestore.rules`](firestore.rules) from this repo, copy **all** of it, and paste it in.
4. Click **Publish**.

## 5. Get your app's keys
1. Click the ⚙️ gear next to **Project Overview**, then **Project settings**.
2. Scroll to **Your apps** and click the **`</>`** (Web) icon.
3. Nickname: `Ba2y web`. **Don't** tick Firebase Hosting. Click **Register app**.
4. You'll see a block of code with `const firebaseConfig = { apiKey: "...", ... }`. Keep this page open.

## 6. Put the keys into the project
1. On GitHub, open the repo and switch to the branch the site is published from.
2. Open **`firebase-config.js`** and click the ✏️ pencil (Edit).
3. Fill in each value between the quotes, copying from the Firebase page. It should look like this, with your own values:
   ```js
   export const firebaseConfig = {
     apiKey: "AIzaSy...",
     authDomain: "ba2y-12345.firebaseapp.com",
     projectId: "ba2y-12345",
     storageBucket: "ba2y-12345.appspot.com",
     messagingSenderId: "1234567890",
     appId: "1:1234567890:web:abc123",
   };
   ```
4. Click **Commit changes**. GitHub Pages updates in 1–2 minutes.

> These keys are **safe to publish**. They only say *which* database to use; the security rules decide what anyone is allowed to do.

## 7. Allow your website's address
1. In Firebase, open **Authentication → Settings → Authorized domains**.
2. Click **Add domain** and enter `farous007-svg.github.io`.

## 8. Try it
1. On your phone, open `https://farous007-svg.github.io/Fakka-project/app/` and create a **Shop** account. It starts with EGP 500 of test money.
2. On a friend's phone, open the same link and create a **Customer** account. It starts with EGP 10.
3. On the shop phone, tap **Give change**, enter `2`, then **Show QR to customer**.
4. On the customer phone, scan the QR with the normal camera app, open the link, and tap **Collect it**.
5. Both screens update instantly. Tap any transaction to see exactly where the money came from and where it went.

**Charity accounts (for donations):** the Donate screen features two partners with logos. Create each account once, from any phone or computer:

| Open this link | Name | Mobile number | PIN |
|---|---|---|---|
| `https://farous007-svg.github.io/Fakka-project/app/?role=charity` | Egyptian Food Bank | `01000016060` | any 6 digits (write it down) |
| same link | 57357 Hospital | `01000057357` | any 6 digits (write it down) |

Log out (⎋, top right) between the two sign-ups. Until an account is created, that charity shows as "Account not set up yet". The logos are in `app/logos/`; to use the official ones, replace `food-bank.svg` and `57357.svg`, or send them to Claude to add.

Any other charity you sign up the same way also appears in the Donate list, below the two featured ones.

---

## See your data (useful for the presentation)
In Firebase, open **Firestore Database → Data**:
- `users`: every wallet and its balance
- `transactions`: every transfer (from, to, amount, time)
- `waitlist`: sign-ups from the website form

These are your activation-day numbers: how many visitors signed up, how much change was sent, and how much was donated or saved.

## Troubleshooting
| Problem | Fix |
|---|---|
| App says "Almost there" | `firebase-config.js` is still empty, or the site hasn't updated yet. Wait 2 minutes and reload. |
| "Not allowed" on every action | The rules weren't published. Repeat step 4. |
| Can't create an account | Email/Password sign-in isn't on. Repeat step 2. |
| "Wrong number or PIN" | Use the same number and 6-digit PIN you signed up with. There's no PIN reset in this prototype. |
