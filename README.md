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

### Setting up the database (once)

1. Create the database and tables: `mysql -u root -p < schema.sql`
2. Set the passwords and create the app's database user: run `Set-DB-Passwords.ps1` in PowerShell. It asks for the passwords (hidden), creates the `helpdesk` MySQL user with access to the `helpdesk` database only, saves that password in `config.json`, and restarts the Helpdesk.
3. If you have tickets in an old `data/tickets.json`, move them with `node migrate-json-to-mysql.js`. It keeps ticket numbers and history, and refuses to run if MySQL already has tickets.

## Signing in

Everyone signs in at **/login** with a **User ID** (Employee ID) and **password**. The login page shows the IPEC logo and "Inderprastha Engineering College HelpDesk Ticketing System".

| Screen | Address | What it does |
|---|---|---|
| Login | `/login` | User ID, password (Show/Hide), Forgot password, Change password, Submit |
| Forgot password | `/forgot-password` | Emails a one-time link to the address on the account; it works for 30 minutes |
| Reset password | `/reset-password?token=…` | Opened from that email; sets a new password |
| Change password | `/change-password` | Signed in: current + new password. From the login page: User ID + current + new password |

- **New accounts** get a temporary password and must set their own at first sign-in.
- **Password rules:** at least 8 characters, at least one letter and one number, must not contain the User ID.
- **5 wrong passwords** in a row lock the account for 15 minutes (or use Forgot password).
- A sign-in lasts **8 hours**; Logout ends it at once. Changing or resetting a password signs the account out everywhere else.
- "Updated by" on a status change is always the signed-in person's name.
- **Who sees which tickets:** every ticket is linked to the account that raised it (`tickets.created_by` → `users.id`). A **user** sees and updates only their own tickets; another person's ticket answers "Ticket not found". An **admin** sees and updates all tickets.
- Passwords are stored only as salted scrypt hashes; session and reset tokens only as SHA-256 hashes.

### Managing accounts

- **Add accounts:** run `Add-Helpdesk-User.ps1` (asks for User ID, name, email, department, role user/admin and a temporary password, typed hidden).
- **List accounts:** `node manage-users.js list`
- **Disable / enable:** `node manage-users.js disable <UserID>` / `enable <UserID>` (disabling signs them out immediately).

The login tables (`users`, `sessions`, `password_resets`) are created by `auth.sql`: `powershell -ExecutionPolicy Bypass -File Run-DB-Update.ps1 auth.sql` (asks for the MySQL root password).

## Running it

```
cd ticket-system
node server.js
```

Then open **http://localhost:3000**. Other employees on the network open `http://<server-ip>:3000`.

Out of the box, email is in **test mode**: nothing is sent, and every email that *would* be sent is written in full to `data/outbox.log`. This lets you check who receives what before going live.

## Setting it up for your organisation

Edit **config.json**:

| Setting | What to put |
|---|---|
| `companyName` | Shown under the title |
| `blocks` | Blocks in the Block dropdown, for example `["A", "B", "C", "D"]`; add a letter here to add a block |
| `database` | MySQL host, port, user (`helpdesk`), password and database name (`helpdesk`) |
| `appUrl` | The address employees use, for example `http://10.0.0.25:3000`. It appears as a link in the emails |
| `departments` | One entry per problem type, with the email address(es) of that department. Add or remove types here and the screen updates automatically |
| `management` | Higher management email addresses, copied on every ticket |
| `notifyManagementOn` | `"created"` copies management on new tickets; `"status"` also copies them on status changes. Remove `"status"` if that's too many emails |
| `emailEmployeeOnStatusChange` | `true` emails the employee when their ticket's status changes |

## Switching on real email

No extra installation is needed: email sending is built in.

1. In `config.json`, fill in the `smtp` section with your mail server details and set `"enabled": true`.
   For Gmail: host `smtp.gmail.com`, port `465`, secure `true`, and a Gmail **App Password** (not the normal password).
2. Restart: double-click Start-Helpdesk.bat.

If an email fails to send, the ticket is still saved, and the failure is recorded in `data/outbox.log`.

## Where the data is kept

All tickets are stored in the MySQL database `helpdesk`:

| Table | Holds |
|---|---|
| `tickets` | One row per ticket: number (TKT-0001…), raiser's details, block, room number, location ("Block C, Room 204"), problem type, priority, description, status, created and updated times |
| `ticket_history` | Every status change: ticket, time, new status, who changed it, remark (linked to `tickets` by a foreign key) |
| `users`, `sessions`, `password_resets` | Accounts, sign-ins and reset links (see auth.sql) |

**Relation between users and tickets:** `tickets.created_by` is a foreign key to `users.id` (`fk_ticket_user`, one user → many tickets). If an account is deleted, its tickets are kept and `created_by` becomes empty (ON DELETE SET NULL); only an admin then sees them. Tickets raised before sign-in existed were linked by matching their Employee ID to a User ID; those with no matching account are visible to admins only.

Times are stored in UTC. To back up: `mysqldump -u root -p helpdesk > helpdesk-backup.sql`. The email log stays in `data/outbox.log`.

If MySQL is not running when the Helpdesk starts (for example just after Windows starts), the Helpdesk keeps retrying every 5 seconds and opens once the database is reachable.

## Files

| File | Purpose |
|---|---|
| `server.js` | The server: checks requests, saves tickets and sends emails |
| `db.js` | MySQL storage: list, create and update tickets (in transactions) |
| `auth.js` | Sign-in: password hashing, sessions, lockout, forgot / reset / change password |
| `public/login.html` | Login, Forgot password, Reset password and Change password screens |
| `public/ipec-banner.png` | IPEC logo banner used on both pages |
| `auth.sql` | Creates the `users`, `sessions` and `password_resets` tables |
| `manage-users.js`, `Add-Helpdesk-User.ps1` | Add, list, disable and enable accounts |
| `Run-DB-Update.ps1` | Applies a database update file as MySQL root |
| `update-ticket-owner.sql` | Adds `tickets.created_by` and the link to `users` (already applied here) |
| `schema.sql` | Creates the `helpdesk` database and its two tables |
| `migrate-json-to-mysql.js` | One-time move of old JSON tickets into MySQL |
| `Set-DB-Passwords.ps1` | Sets the MySQL passwords and the app's database user |
| `public/index.html` | The single screen employees use |
| `config.json` | Database connection, departments, email addresses and mail server settings |
| `data/` | The email log (`outbox.log`); the old `tickets.json.migrated` archive |

## Notes for production use

- Everyone must sign in. Users see and update only their own tickets; admins see and update all. Department staff who must work on tickets they did not raise currently need the admin role.
- The site runs on plain HTTP inside the campus network. Before it is reachable from outside the campus, put it behind HTTPS.
- Storage is MySQL, so many people can raise and update tickets at the same time; each change runs in a transaction.
# HelpDesk-Ticketing-System
#   I P E C - T I C K E T - M A S T E R  
 #   I P E C - T I C K E T - M A S T E R  
 #   I P E C - T I C K E T - M A S T E R  
 