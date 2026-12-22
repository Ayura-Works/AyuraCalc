# AyuraCalc

**AyuraCalc** is a fast, everyday scientific calculator for **Android** and **Windows** that discreetly conceals a private, approval-gated messaging and calling space.

On the surface, it works like a standard calculator with zero visual hints of anything else. When you enter the secret unlock expression and press `=`, the calculator seamlessly transitions into a private communication vault—and instantly locks back to the calculator the moment you switch apps, minimize the window, or turn off your screen.

---

## Downloads & Installation

Grab the latest builds from the **[Releases](../../releases)** page (or the latest workflow run under **Actions**):

| Platform | File | How to Install |
|---|---|---|
| **Android** | `AyuraCalc-Android-Release-APK` (`.apk`) | Download the APK on your phone, allow **Install from unknown sources** if prompted, and install. |
| **Windows** | `AyuraCalc-Windows-x64.exe` | Portable executable—no installer required. Double-click to run. |

---

## How It Works

### 1. Standard Calculator Mode
When opened, AyuraCalc functions as a regular calculator:
* Supports standard and scientific calculations with a clean, neutral interface.
* Behaves and appears like a normal calculator in your app drawer, taskbar, and recent apps list.

### 2. Unlocking Private Chat Mode
To open the hidden messaging space:
1. Obtain the **secret unlock expression** by contacting the owner at **[ayushraj03404@gmail.com](mailto:ayushraj03404@gmail.com)**.
2. Type the secret expression directly into the calculator and press **`=`**.
3. The input and calculation history are cleared automatically, and the private vault opens immediately.

> **Note:** For security reasons, the secret unlock expression is not published in this repository. Reach out to **[ayushraj03404@gmail.com](mailto:ayushraj03404@gmail.com)** to request access.

---

## Account Creation & Verification

Access to AyuraCalc is **invite/approval-based**. Every new account must be approved by the owner before you receive your unique **Access ID**.

1. **Open Sign Up:** Unlock the private mode using the secret expression and select **Create Account / Sign Up**.
2. **Enter Your Details:** Provide your **Name** and a valid **Email Address**.
3. **Choose Access ID Delivery:** Select how you want to receive your Access ID once approved:
   * **Direct Contact:** Your registration details are sent to the owner, who will share your Access ID with you directly one-to-one.
   * **Automatic Email After Approval:** Once the owner clicks **Grant Access**, your unique Access ID is automatically emailed to you.
4. **Wait for Approval:** The owner reviews your request and approves your account.
5. **Sign In:** Enter your registered email and your **Access ID** (and complete email verification if prompted). Your session persists across restarts so you don't have to log in every time you unlock the calculator.

---

## Your Access ID & Adding Contacts

AyuraCalc does not use public usernames, phone numbers, or searchable directories. People can only connect with you if they have your **Access ID**.

### Finding Your Access ID
* Inside the unlocked vault, open the **Settings** menu.
* Tap the **Copy** button next to your **Access ID** to share it privately with someone you trust.

### Adding People
1. Open the **Contacts / Add Contact** section inside the vault.
2. Enter the other person's **Access ID** and send a contact request.
3. Complete the **OTP / verification confirmation** step to finalize the request.
4. Once the other person accepts your request, you can start chatting and calling immediately.

---

## Features Inside Private Mode

* **Real-Time Messaging:** Instant 1-on-1 text chat powered by WebSockets.
* **Media Sharing:** Send and view photos, videos, and voice messages directly inside conversations.
* **Mutual Deletion:** Either participant can delete messages or shared media cleanly from the conversation.
* **Mode-Gated Voice & Video Calls:** Peer-to-peer WebRTC voice and video calling. Calls only ring and connect when **both** users are actively inside the unlocked vault—if the recipient is not in private mode, the call is blocked silently and the caller is notified, so an incoming call never blows your cover.
* **Disguised Notifications:** Background alerts appear as harmless calculator reminders (e.g., *"Don't miss calculations"*), never exposing sender names or message content.

---

## Stealth & Security Protections

* **Instant Auto-Lock:** Locking your phone, pressing Home, switching apps, minimizing the Windows app, or losing window focus immediately disconnects the active session view and returns to the calculator screen.
* **Screen & Recents Masking:**
  * **Android:** Protected with `FLAG_SECURE` and `excludeFromRecents` to block screenshots, screen recording, and recent-apps thumbnails.
  * **Windows:** Protected with content protection (`setContentProtection`) to mask taskbar previews and screen captures.
* **Zero Trace on Trigger:** Typing the secret expression never saves to the calculator's history.

---

## Tech Stack

* **Android App:** Kotlin, WebView bridge, WorkManager background polling (based on [OpenCalc](https://github.com/clementwzk/OpenCalc)).
* **Windows Desktop App:** Electron portable wrapper with native content protection.
* **Backend:** Cloudflare Workers (Hono), Cloudflare D1 (SQLite), Cloudflare Durable Objects (WebSocket Hibernation), and Brevo email verification.

---

## Contact & Access Requests

To request the **secret unlock expression**, check on an **account approval**, or report a bug, email the owner:

**Email:** [ayushraj03404@gmail.com](mailto:ayushraj03404@gmail.com)  
**Maintained by:** Ayura Works
