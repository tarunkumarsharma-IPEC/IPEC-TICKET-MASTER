# Helpdesk Ticket System

A single-screen web app where any employee can raise a ticket for a Network, Electrical, Carpentry, Plumbing, Housekeeping or other problem. When a ticket is raised, the concerned department is emailed, with higher management copied, and the employee gets a confirmation email.

## What it does

- **One screen.** The left side raises a ticket, and the right side lists tickets with filters and search: **"My tickets"** for a user (only the tickets they raised), **"All tickets"** for an admin.
- **Ticket numbers** are generated automatically (TKT-0001, TKT-0002, …).
- **When a ticket is raised:**
  - The concerned department receives an email (**To**).
  - Higher management is copied (**Cc**).
  - The employee who raised it gets a confirmation, if they gave an email address.
- **Status updates** (Open → In Progress → Resolved → Closed) are made from the same screen, with the updater's name and a remark. Each change is emailed to the department, management and the employee.
- The full history of every ticket is kept.
- Employees' own details are remembered on their computer, so next time they only fill in the problem.
- The ticket list refreshes every 30 seconds.

## Requirements

- **Node.js 18 or later.**
- **MySQL 8** (installed here as MySQL Server 8.4, Windows service `MySQL84`, listening only on 127.0.0.1:3306).
- The **mysql2** package (`npm install` in this folder installs it from package.json).

### Settings file (once)

`config.json` holds the real passwords (database and Gmail App Password), so it is **not** in the Git repository (see `.gitignore`).
On a new PC, copy `config.example.json` to `config.json` and fill in the passwords and email addresses there. Never commit `config.json` or the `data/` folder.

### Setting up the database (once)

1. Create the database and tables: `mysql -u root -p < schema.sql`
2. Set the passwords and create the app's database user: run `Set-DB-Passwords.ps1` in PowerShell. It asks for the passwords (hidden), creates the `helpdesk` MySQL user with access to the `helpdesk` database only, saves that password in `config.json`, and restarts the Helpdesk.
3. If you have tickets in an old `data/tickets.json`, move them with `node migrate-json-to-mysql.js`. It keeps ticket numbers and history, and refuses to run if MySQL already has tickets.

## Signing in

Everyone signs in at **/login** with a **User ID** (Employee ID) and **password**. The login page shows the IPEC logo banner and the heading "HelpDesk Ticketing System".

| Screen | Address | What it does |
|---|---|---|
| Login | `/login` | On a PC: a navy college panel (IPEC logo, Raise a ticket, Book Facility) beside the sign-in box. User ID, password (eye to show/hide), Forgot password, **Sign in**. On a phone: one column. There is no Create an account link; new users open `/signup` directly (when sign-up is on) or are added on Manage Users |
| Sign up | `/signup` | A first-time user asks for an account (see "Sign-up for new users" below) |
| Forgot password | `/forgot-password` | Emails a one-time link to the address on the account; it works for 30 minutes |
| Reset password | `/reset-password?token=…` | Opened from that email; sets a new password |
| Change password | `/change-password` | Only after signing in: the **Change Password** button on the home screen (current + new password). Not on the login page; opening it while signed out goes to sign-in first |

- **New accounts** get a temporary password and must set their own at first sign-in. A temporary password works for **7 days** (`tempPasswordDays` in config.json); after that the admin resets it.
- **Password rules:** 8 to 20 characters, no spaces, at least one letter and one number, must not contain the User ID. Letters, numbers and special characters are allowed.
- **User ID and password boxes** (login, sign-up, forgot / reset / change password): at most **20 characters**, **no spaces** (typed spaces are ignored, pasted spaces removed), letters, numbers and special characters only. The server checks the same rule. New User IDs (Manage Users, sign-up) are also limited to 20 characters.
- **5 wrong passwords** in a row lock the account for 15 minutes (or use Forgot password).
- A sign-in lasts **8 hours**; Logout ends it at once. Changing or resetting a password signs the account out everywhere else.
- "Updated by" on a status change is always the signed-in person's name.
- **Who sees which tickets:** every ticket is linked to the account that raised it (`tickets.created_by` → `users.id`). A **user** sees and updates only their own tickets; another person's ticket answers "Ticket not found". An **admin** sees and updates all tickets.
- Passwords are stored only as salted scrypt hashes; session and reset tokens only as SHA-256 hashes.

### Managing accounts: the Manage Users screen

Admins see a **Manage Users** button in the blue account bar (address `/admin/users`); it shows an orange **"1 new"** badge when sign-up requests are waiting. Normal users cannot open it.

**Add / edit user field rules** (checked on screen and by the server; also applied to CSV import): letters, numbers and special characters only.

| Field | Max length | Spaces |
|---|---|---|
| User ID | 20 | not allowed |
| Full name | 20 | single spaces between words |
| Email | 50 | not allowed |
| Department | 20 | single spaces between words |

| Action | What happens |
|---|---|
| **+ Add user** | User ID, full name, email, department, role (user / staff / admin; staff also tick the departments they handle). The system creates a temporary password such as `Ipec-7kQ4-29xm`. If the user has an email address it is emailed to them; otherwise it is shown **once** on screen, with **Print password slips** |
| **Import from Excel / CSV** | In Excel, *File → Save As → CSV*. Columns: `UserID, Name, Email, Department, Role`, and for staff `Handles` (e.g. `Carpentry; Plumbing`) (a sample file can be downloaded on the screen). Up to 1000 users at a time; each row is reported as added or not added, with the reason |
| **Edit** | Change User ID, name, email, department or role. A new User ID or role signs the person out; they sign in again with the new User ID and the same password, and are emailed about a new User ID or email address. Tickets stay with the account |
| **Reset password** | New temporary password (emailed, or shown once); the old password stops working and the person is signed out |
| **Disable / Enable** | Disabled accounts cannot sign in and are signed out at once; tickets and history are kept |
| **Unlock** | Ends the 15-minute lock after 5 wrong passwords |
| **Delete** | Only for an account that has **never raised a ticket**, after a "cannot be undone" confirmation. Otherwise the screen offers **Disable instead** |
| **Sign-up requests** | A yellow panel at the top lists people waiting for approval (User ID, name, department, email, whether the email was checked). **Approve** creates the account (role User, with the password they chose); **Reject** asks for an optional reason. They are emailed either way |
| **Change log** | Every add, import, edit, reset, disable, enable, unlock, delete, sign-up, approval and rejection, with who did it and when (table `user_audit`) |

### Department staff: who handles each type of ticket

Each problem type (Network / IT, Electrical, Carpentry, Plumbing, Housekeeping, Other / Admin) can be mapped to the people responsible for it:

1. On **Manage Users**, add or edit the person, set **Role** to **Staff (handles tickets)** and tick the departments they handle under **Handles these departments** (one or more). Give them an **email address**: that is where the tickets go. The list shows a **Handles** column, and the role filter has **Staff**.
2. **New tickets** and **status changes** of a department are emailed to all its **active staff members**, with management in Cc as before. Each email has an **Open ticket** button that opens that ticket (after sign-in if needed).
   The department's support mailbox in `config.json` (`departments` → `emails`, e.g. IT.Support@ipec.org.in) always gets them too.
3. When a staff member signs in, the ticket list shows **only their departments' tickets** (heading e.g. "Electrical, Plumbing: tickets"), with an **Over 24 h** count of tickets not resolved within a day. They change the status and add a remark there; the employee is emailed as usual. A drop-down switches to **Tickets I raised** for their own complaints.
4. Staff cannot see other departments' tickets or the Manage Users screen. Changing a person's role away from Staff removes their mapping and signs them out. Mapping changes are in the change log ("Handles: … → …").

The mapping is stored in the `user_departments` table, added by `staff.sql` (already applied here) or, on a new install, by `auth.sql`.

Safety rules: an admin cannot disable, delete or reset their own account, or remove their own admin role; and there must always be at least one active admin.

### Sign-up for new users

A first-time user opens `/signup` (the login page no longer links to it; share the address, e.g. http://172.16.16.104:3000/signup, when sign-up is on):

1. They fill in **User ID** (Employee ID / Roll No.), **full name**, **college email**, **department** and a **password** (same rules as above).
2. A **6-digit code** is emailed to them (valid 15 minutes); they type it in to prove the email address is theirs. "Send a new code" works once a minute, at most 5 times.
   The email has the subject "Confirm your email address for the IPEC HelpDesk" and is sent as plain text + HTML. If it does not arrive, it is usually in **Spam**. If it never comes, the request still shows on the Manage Users screen as **"Code not confirmed yet"**, and an admin who knows the person can approve it anyway (the change log notes that the code was not confirmed).
3. The request waits for an **admin to approve it** on the Manage Users screen. The admins are emailed about each new request, and the person is emailed when it is approved or rejected.
4. They then sign in with their User ID and the password they chose. Until then, signing in with that User ID and password says whether the request is waiting, unfinished or rejected.

Rules: sign-up always creates a normal **user** (only an admin can give admin rights); a User ID or email address that already has an account is refused ("use Forgot password"); 5 wrong codes stop that code; at most 10 sign-ups an hour from one network address; unfinished sign-ups are deleted after a day. The password is stored only as a scrypt hash and the code only as a SHA-256 hash.

Settings (optional) in config.json, section `"signup"`:

| Setting | Default | Meaning |
|---|---|---|
| `enabled` | `true` | `false` turns sign-up off |
| `requireApproval` | `true` | `false` creates the account straight after the email code is confirmed |
| `verifyEmail` | `true` | Email the 6-digit code. If email sending is off, the code step is skipped and admin approval is always required |
| `allowedEmailDomains` | `[]` (any) | e.g. `["ipec.org.in"]`: only college email addresses can sign up |
| `departments` | `[]` | e.g. `["CSE", "IT", "ECE"]`: a fixed drop-down list. Empty = a free box that suggests the departments already in use |

The `signup_requests` table is created by `signup.sql` (already applied here) or, on a new install, by `auth.sql`.

From the command line (on the server PC) the older tools still work: `Add-Helpdesk-User.ps1`, `node manage-users.js list`, `node manage-users.js disable <UserID>` / `enable <UserID>`.

The login tables (`users`, `sessions`, `password_resets`, `user_audit`) are created by `auth.sql`; on an existing install, `user-admin.sql` adds the temporary-password expiry and the change log. Run either with `powershell -ExecutionPolicy Bypass -File Run-DB-Update.ps1 <file>.sql` (asks for the MySQL root password).

**Forgot the MySQL root password?** It cannot be recovered, only reset: run `Reset-MySQL-Root.ps1` (asks for administrator rights and the new password, typed hidden). No data is changed; MySQL restarts once.

## Facility Booking (seminar and conference halls)

Everyone who is signed in can open **Book Facility** in the blue account bar (address `/facilities`).

- **Calendar:** a week view of all halls, one colour per hall, with a red line for "now". It shows who booked what, and when. Bookings with a dashed border are **waiting for approval**: the slot is held for that person. Use ‹ / This week / › to move between weeks, and the drop-down to show one hall.
- **Book a facility:** click an empty time in the calendar, or **+ Book a facility**. Choose the hall, date, start and end time (15-minute steps), purpose, expected people, contact phone and requirements (projector, microphone / sound, video conferencing, AC, refreshments, seating arrangement).
  - The form checks the slot as you type. If it is taken it says by what, and offers the free times that day as buttons.
  - It warns when more people are expected than the hall seats.
  - Two people can never get the same slot: the check is repeated inside a database transaction when the request is saved.
- **My bookings:** the person's own bookings with their status (waiting for approval, approved, rejected with the reason, cancelled). Upcoming ones can be cancelled, which frees the slot; rejected or cancelled ones can be booked again.
- **Emails:** the person booking gets "request received", then "approved" or "not approved" (with the reason). Admins are emailed about each new request. Halls that need no approval send "booking confirmed" at once.

**Admins** also get:

| Feature | What it does |
|---|---|
| **Booking requests waiting for approval** | A yellow panel at the top. Each request shows the hall, time, purpose, people and requirements, who booked it, and whether it fits the hall's seats. **Approve** or **Reject** (with an optional reason, emailed). The **Book Facility** button on the tickets page shows "N to approve". |
| **Cancel any booking** | With a reason, which is emailed to the person (for example, the hall is needed for an exam). |
| **Manage facilities** | Add or edit halls: name, block, room, seats, equipment, notes for people booking, whether bookings need approval, and whether the hall can be booked at all (hide it during repairs). |

Rules: bookings only between the booking hours, not in the past, and at most 60 days ahead. Three sample halls (Seminar Hall, Conference Hall, Auditorium) were added to start with: edit them with **Manage facilities**.

Settings (optional) in config.json, section `"booking"`:

| Setting | Default | Meaning |
|---|---|---|
| `enabled` | `true` | `false` stops new bookings |
| `openTime` / `closeTime` | `"08:00"` / `"18:00"` | Booking hours (24-hour clock) |
| `maxDaysAhead` | `60` | How far ahead people can book |

The tables `facilities` and `bookings` are created by `facilities.sql` (already applied here).

## Running it

```
cd ticket-system
node server.js
```

Then open **http://localhost:3000**. Other employees on the network open `http://<server-ip>:3000`.

On the college PC, use the scripts instead of `node server.js`:

- `Start-Helpdesk.bat` starts it in the background (it also starts by itself when you log in to Windows).
- `Stop-Helpdesk.bat` stops it.
- Both go through `keep-running.js`, which starts `server.js` and **starts it again within 5 seconds if it ever stops**. If it stops 5 times within a minute, it waits a minute before trying again.
- Everything the server prints (start-up, errors, crashes and restarts, with date and time) goes to **`data/server.log`**. If the Helpdesk was down, look there first. Above 5 MB, the older part moves to `data/server.old.log`.

### Start automatically every morning

The server already starts when you log in to Windows. To also start it at a fixed time each day (useful if the PC restarts overnight and waits at the login screen):

1. Double-click **`Install-Daily-Start.bat`** once. It adds a Windows scheduled task, **Helpdesk Daily Start**, that runs `Start-Helpdesk.bat` at **9:00 AM** every day.
2. The PC must be switched on at that time (Windows cannot start a PC that is off).
3. As set up, it starts once you are logged in. To start it even at the login screen, open **Task Scheduler**, open the **Helpdesk Daily Start** task, and on the **General** tab choose **Run whether user is logged on or not** (Windows asks for your password once).

To change the time, re-run `Install-Daily-Start.bat` after editing the `09:00` in it, or change the trigger in Task Scheduler. To remove it, run **`Uninstall-Daily-Start.bat`**.

Out of the box, email is in **test mode**: nothing is sent, and every email that *would* be sent is written in full to `data/outbox.log`. This lets you check who receives what before going live.

## Setting it up for your organisation

Edit **config.json**:

| Setting | What to put |
|---|---|
| `companyName` | Shown under the title |
| `blocks` | Blocks in the Block dropdown, for example `["A", "B", "C", "D"]`; add a letter here to add a block |
| `database` | MySQL host, port, user (`helpdesk`), password and database name (`helpdesk`) |
| `appUrl` | The address employees use, for example `http://10.0.0.25:3000`. It appears as a link in the emails |
| `departments` | One entry per problem type, with the email address(es) of that department. These addresses are used only while no Staff member is mapped to the type (see "Department staff"). Add or remove types here and the screen updates automatically; keep the keys (`Network`, `Carpenter`, …) unchanged, because tickets and staff mappings use them |
| `management` | Higher management email addresses, copied on every ticket |
| `notifyManagementOn` | `"created"` copies management on new tickets; `"status"` also copies them on status changes. Remove `"status"` if that's too many emails |
| `emailEmployeeOnStatusChange` | `true` emails the employee when their ticket's status changes |
| `tempPasswordDays` | Optional: how many days a temporary password works (default 7) |
| `signup` | Optional: sign-up settings (see "Sign-up for new users") |
| `booking` | Optional: Facility Booking hours and how far ahead (see "Facility Booking") |

## Switching on real email

No extra installation is needed: email sending is built in.

1. In `config.json`, fill in the `smtp` section with your mail server details and set `"enabled": true`.
   For Gmail: host `smtp.gmail.com`, port `465`, secure `true`, and a Gmail **App Password** (not the normal password).
2. Restart: double-click Start-Helpdesk.bat.

If an email fails to send, the ticket is still saved, and the failure is recorded in `data/outbox.log`.

### Sending from NoReply@ipec.org.in

ipec.org.in uses Google Workspace, so the HelpDesk can send through `smtp.gmail.com` as **NoReply@ipec.org.in**.

1. The college Google Workspace admin creates the mailbox, either:
   - **a separate user** `NoReply@ipec.org.in` (simplest), or
   - **an alias** `NoReply@ipec.org.in` on an existing Workspace account. That account then adds it under Gmail Settings, **Accounts, Send mail as**.
2. On the account that signs in (the NoReply user, or the account holding the alias): switch on **2-Step Verification**, then create an **App Password** at myaccount.google.com/apppasswords.
3. In `config.json`, in the `smtp` section:
   - `"user"`: the account that signs in (`NoReply@ipec.org.in`, or the account holding the alias)
   - `"pass"`: the App Password (type it yourself; never share it)
   - `"from"`: `"IPEC HelpDesk <NoReply@ipec.org.in>"`
   - optional `"replyTo"`: an address that should get replies, such as the IT helpdesk mailbox. Leave it `""` for none.
   - optional `"noReplyNote"`: `true` (default) adds "This is an automated message. Please do not reply" at the bottom of each email sent from a NoReply address. Set `false` to leave it out.
4. Restart with `Start-Helpdesk.bat`. `data/server.log` shows "Email is ON: sending as IPEC HelpDesk <NoReply@ipec.org.in>".

### Who gets which ticket email

| Email | Goes to | Sent from |
|---|---|---|
| New ticket, Network / IT | `IT.Support@ipec.org.in` (+ any staff mapped to it), management in Cc | NoReply@ipec.org.in |
| New ticket, Electrical, Carpentry, Plumbing, Housekeeping, Other / Admin | `ADMIN.support@ipec.org.in` (+ any staff mapped to it), management in Cc | NoReply@ipec.org.in |
| Confirmation ("Your ticket ... has been registered") | the employee who raised the ticket | NoReply@ipec.org.in |
| Status changed | the department's support mailbox (+ management), and a separate "Your ticket ... is now ..." email to the employee | NoReply@ipec.org.in |

The support mailboxes are the `emails` under each department in `config.json`. The no-reply mailbox is the `noReply` section:

```json
"noReply": {
  "user": "NoReply@ipec.org.in",
  "pass": "the 16-letter App Password of NoReply",
  "from": "IPEC HelpDesk <NoReply@ipec.org.in>"
}
```

- The `pass` must be an **App Password** of NoReply (2-Step Verification on, then myaccount.google.com/apppasswords), not its normal password.
- Until it is entered, or if NoReply's login fails, the emails go from the main `smtp` account, so nothing is lost. `data/outbox.log` records which account sent each email; `data/server.log` shows "No-reply email: ..." at start-up.
- To let IT.Support and ADMIN.support **change ticket status** in the app, add them on **Manage Users** as **Staff** with those email addresses and tick their departments.

Every email also carries `Auto-Submitted: auto-generated`, so mail servers don't send out-of-office replies back to it. For best delivery, the admin should also switch on **DKIM** for ipec.org.in in the Google Admin console.

## Where the data is kept

All tickets are stored in the MySQL database `helpdesk`:

| Table | Holds |
|---|---|
| `tickets` | One row per ticket: number (TKT-0001…), raiser's details, block, room number, location ("Block C, Room 204"), problem type, priority, description, status, created and updated times |
| `ticket_history` | Every status change: ticket, time, new status, who changed it, remark (linked to `tickets` by a foreign key) |
| `users`, `sessions`, `password_resets` | Accounts (including when a temporary password expires), sign-ins and reset links (see auth.sql) |
| `user_departments` | Which departments (problem types) each staff member handles: user, department key |
| `user_audit` | Change log of the Manage Users screen: time, admin, action, User ID, details |
| `signup_requests` | Sign-up requests from the login page: details, password hash, status (unverified / pending / approved / rejected), code hash and expiry, who decided and why |
| `facilities` | Halls that can be booked: name, block, room, seats, equipment, notes, needs approval, bookable |
| `bookings` | Hall bookings: hall, start and end (local time), purpose, people, requirements, phone, booked by, status (pending / approved / rejected / cancelled), who decided and why |

**Relation between users and tickets:** `tickets.created_by` is a foreign key to `users.id` (`fk_ticket_user`, one user → many tickets). If an account is deleted, its tickets are kept and `created_by` becomes empty (ON DELETE SET NULL); only an admin then sees them. Tickets raised before sign-in existed were linked by matching their Employee ID to a User ID; those with no matching account are visible to admins only.

Times are stored in UTC. To back up: `mysqldump -u root -p helpdesk > helpdesk-backup.sql`. The email log stays in `data/outbox.log`.

If MySQL is not running when the Helpdesk starts (for example just after Windows starts), the Helpdesk keeps retrying every 5 seconds and opens once the database is reachable.

## Files

| File | Purpose |
|---|---|
| `server.js` | The server: checks requests, saves tickets and sends emails |
| `keep-running.js` | Starts `server.js`, logs to `data/server.log` and restarts it if it stops |
| `Start-Helpdesk.bat`, `Stop-Helpdesk.bat`, `Helpdesk-Server.vbs` | Start (in the background) and stop the Helpdesk; the `.vbs` is also copied to the Windows Startup folder |
| `Install-Daily-Start.bat`, `Uninstall-Daily-Start.bat` | Add / remove the "Helpdesk Daily Start" scheduled task that starts the Helpdesk at 9:00 AM each day |
| `public/icon-*.png`, `public/apple-touch-icon.png`, `public/manifest.webmanifest` | Home-screen icon and install details for phones |
| `db.js` | MySQL storage: list, create and update tickets (in transactions) |
| `auth.js` | Sign-in: password hashing, sessions, lockout, forgot / reset / change password |
| `public/login.html` | Login, Forgot password, Reset password and Change password screens |
| `public/ipec-banner.png` | IPEC logo banner used on both pages |
| `auth.sql` | Creates the `users`, `sessions` and `password_resets` tables |
| `public/admin-users.html` | The Manage Users screen (admins only) |
| `users-admin.js` | Manage Users logic: add, import, edit, reset, disable/enable, unlock, delete, change log |
| `user-admin.sql` | Adds temporary-password expiry and the `user_audit` table (already applied here) |
| `signup.js` | Sign-up for new users: form checks, emailed code, admin approve / reject, sign-in hints |
| `bookings.js` | Facility Booking: calendar data, clash check and free times, approve / reject / cancel, halls, emails |
| `facilities.sql` | Adds the `facilities` and `bookings` tables and three sample halls (already applied here) |
| `public/facilities.html` | The Facility Booking page |
| `signup.sql` | Adds the `signup_requests` table (already applied here) |
| `staff.sql` | Adds the Staff role and the `user_departments` table (already applied here) |
| `Reset-MySQL-Root.ps1` | Resets a forgotten MySQL root password |
| `manage-users.js`, `Add-Helpdesk-User.ps1` | Command-line: add, list, disable and enable accounts |
| `Run-DB-Update.ps1` | Applies a database update file as MySQL root |
| `update-ticket-owner.sql` | Adds `tickets.created_by` and the link to `users` (already applied here) |
| `schema.sql` | Creates the `helpdesk` database and its two tables |
| `migrate-json-to-mysql.js` | One-time move of old JSON tickets into MySQL |
| `Set-DB-Passwords.ps1` | Sets the MySQL passwords and the app's database user |
| `public/index.html` | The single screen employees use |
| `config.json` | Database connection, departments, email addresses and mail server settings. **Contains passwords: not in Git** |
| `config.example.json` | The same settings without passwords or real addresses; copy it to `config.json` |
| `.gitignore` | Keeps `config.json`, `data/` and `node_modules/` out of Git |
| `data/` | The server log (`server.log`), the email log (`outbox.log`), archives and backups. **Contains staff details: not in Git** |

## Notes for production use

- Everyone must sign in. Users see and update only their own tickets; admins see and update all. Department staff who must work on tickets they did not raise currently need the admin role.
- The site runs on plain HTTP inside the campus network. Before it is reachable from outside the campus, put it behind HTTPS.
- Storage is MySQL, so many people can raise and update tickets at the same time; each change runs in a transaction.
# HelpDesk-Ticketing-System
# IPEC-TICKET-MASTER
# IPEC-TICKET-MASTER
# IPEC-TICKET-MASTER
