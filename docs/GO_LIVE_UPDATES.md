# Putting the December 2026 updates live

These updates add:

- **BINUS email confirmation**: new accounts must click a link sent to their
  `@binus.ac.id` inbox before they can sign in.
- **Several photos per listing**: up to 5, with a cover photo and a gallery on
  the item page.
- **Report and block**: students can report a listing or another student and
  block someone; admins get a reports queue on `/admin`.

> **Status, 30 December 2026:** step 1 has been run on KostCycleV2. Do not run
> it again. Email confirmation (steps 2 to 6) is **not** switched on; those
> steps are only needed if the team decides to use it later.

Do the steps **in this order**. Steps 1 to 5 are in the Supabase dashboard of
the live project (KostCycleV2). Nothing changes for students until step 7.

## 1. Run the new migration

1. Supabase → **SQL Editor → New query**.
2. Paste **all** of `supabase/migrations/202612300001_photos_reports_blocks.sql`
   and click **Run**. Expect **Success. No rows returned**.
3. Run it **once only**. It adds the `image_urls` column, the `reports` and
   `user_blocks` tables and five functions. No existing data is changed.

The live site keeps working after this step: the old code ignores the new
column and tables.

## 2. Give Supabase an email sender (custom SMTP)

Supabase's built-in sender only delivers to members of your Supabase team and
only about 2 emails an hour, so students would never get their link. Pick one:

**Option A: a Gmail account (simplest, about 500 emails a day)**

1. Use a Gmail account for the project (for example a new KostCycle Gmail).
2. Turn on **2-Step Verification** for it (Google Account → Security).
3. Google Account → Security → **App passwords**: create one called
   "Supabase". Copy the 16-character password.
4. Supabase → **Authentication → Emails → SMTP Settings**, turn on
   **Enable custom SMTP** and fill in:
   - Sender email: the Gmail address
   - Sender name: `KostCycle`
   - Host: `smtp.gmail.com`
   - Port: `465`
   - Username: the Gmail address
   - Password: the 16-character app password
5. Save.

**Option B: Brevo (free, 300 emails a day)**

Create a free Brevo account, verify a sender address under *Senders*, then
copy the SMTP login and an SMTP key from *Settings → SMTP & API* into the same
Supabase screen (host `smtp-relay.brevo.com`, port `587`). The sender email
must exactly match the verified Brevo sender.

Then open **Authentication → Rate Limits** and set *emails per hour* to
about `100`, so a class demo with many sign-ups is not blocked.

## 3. Use the KostCycle confirmation email

1. **Authentication → Emails → Templates → Confirm signup**.
2. Subject: `Confirm your KostCycle account`
3. Message body: paste all of `supabase/email-templates/confirm-signup.html`.
4. Save.

## 4. Check the link addresses

**Authentication → URL Configuration**:

- **Site URL**: `https://kostcycle-ten.vercel.app`
- **Redirect URLs** must include `https://kostcycle-ten.vercel.app/login`
  (keep the `localhost` entries for development).

## 5. Turn on Confirm email

**Authentication → Sign In / Providers → Email** → turn on **Confirm email**
and save.

Existing accounts are not affected: Supabase already counts them as
confirmed, so everyone who signed up before can still sign in.

## 6. Test with a real BINUS address

1. Open the live site in a private window and sign up with a BINUS email.
2. You should see "We sent a confirmation link". Check the inbox (and the
   Junk folder the first time).
3. Click the link. You land on KostCycle, signed in.
4. Try signing in before confirming with a second address: you should see
   "Confirm your email first" and a **Resend confirmation email** button.

If no email arrives, Supabase → **Logs → Auth** shows the SMTP error.

## 7. Merge the pull request

Merging into `main` deploys the new app on Vercel. After it deploys, test:

- **Photos**: list an item with 3 photos, reorder them, make another the
  cover, then open the item and swipe through the gallery.
- **Report**: from a second account, open that item and press **Report**.
  As an admin, open `/admin` and see it under **Open reports**. *Dismiss*
  closes it; *Archive listing* hides the item.
- **Block**: from the second account press **Block** on the seller. Their
  items disappear from Browse, reserving and chat are refused both ways, and
  **My Profile → Blocked students** can undo it.
- Three reports from three different students hide a listing automatically
  until an admin reviews it.

## If something goes wrong

- Turning **Confirm email** off again (step 5) instantly returns sign-up to
  how it was.
- The new code also runs against a database where step 1 has not been done
  yet: listings then keep one photo, and report and block show an error
  asking for the migration.
