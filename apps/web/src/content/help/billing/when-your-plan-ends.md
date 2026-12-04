---
title: "What happens when my trial or plan ends?"
description: "Dynamic codes stop working, uploaded files are no longer served and the app is locked. We keep everything for 1 year, and choosing a plan brings it back. Then it's deleted."
topic: billing
order: 5
popular: true
updated: 2026-09-28
---

Your workspace's plan ends when your free trial ends without a paid plan, or when a subscription ends: for example, you cancelled and the period you paid for is over, or a renewal payment couldn't be taken. From then on, the workspace is switched off. Nothing is deleted straight away, and you have 1 year to bring it back.

## What stops working

- **Your dynamic codes.** Anyone who scans one sees a page saying "This QR code has expired" instead of your website or landing page. Contact downloads, calendar files, feedback forms and password pages stop working too. The page has a **Renew plan** button for the code's owner. Codes that you or a teammate paused are the exception: they keep showing the paused page.
- **Your uploaded files,** such as PDFs, images, audio, video and logos, are no longer served through QRForge links. Copies that people already downloaded, or that are still cached on their devices, may remain.
- **Most of the app.** When you sign in, you see **Your plan has ended**. Your codes, analytics, bulk create, team and domains are locked, so you can't view, create, edit or download codes. **Billing**, **Help & support**, and the **Profile** and **Privacy & data** tabs in **Settings** stay open.

## What keeps working

Static WiFi, vCard, event and text codes. Their content is stored in the printed pattern, so scanning them never reaches our servers. They keep working whatever happens to your plan, even after your workspace is deleted, and nobody can switch them off, not even us.

## We keep everything for 1 year

Your codes and their short links, designs, files, folders, domains, team and analytics are kept for 1 year (365 days) after your plan ended. Days are counted in UTC, from the day your plan ended (day 0).

| Day | What happens |
|---|---|
| Day 0 | Your plan ends. Dynamic codes stop working, uploaded files are no longer served and the app is locked. We email the workspace's owner and admins. |
| Day 335 | A reminder email: your data will be deleted in 30 days. |
| Day 358 | A last reminder: 7 days left. |
| Day 365 | The last day we keep your data. It's kept until the end of this day (UTC). |
| After day 365 | Our daily clean-up runs at 09:00 UTC. At its first run after that day, we delete the workspace and everything in it, and the accounts of members who aren't in any other workspace. This can't be undone. |

If the last reminder goes out late, we keep your data longer, so you always get at least 7 full days after it. We never delete the workspace before the last reminder has been sent. The **Your plan has ended** screen and the **Billing** page show the last day we keep your data, and how many days are left.

Choose a plan before the end of the last day we keep your data, and everything comes back within about a minute, as you left it: the same codes with the same short links, so there's nothing to reprint.

Once the workspace is deleted, the short links of its dynamic codes stop working for good. We retire them and never give them to anyone else, so nobody can take over your printed codes. If it was the only workspace you belonged to, your account and your support messages are deleted with it. Static codes keep working, because they never depended on us.

> Note: Detailed scan records are always kept for 13 months, and codes in the trash for 30 days, so the oldest scan records and anything in the trash are still deleted during that year.

## Turn everything back on

1. Sign in. You'll see **Your plan has ended**.
2. Select **Choose a plan**.
3. Pick a plan and complete the checkout.

Your dynamic codes and files work again within about a minute, and the whole app is unlocked.

Any plan switches your codes back on, except the ones that were off for their own reasons: codes you paused stay paused until you select **Activate**, and codes past their own expiry date or scan limit stay expired. If you have more codes than your new plan allows, they all keep working. You just can't create more until you're under the limit. Features your new plan doesn't include, such as smart redirects on a smaller plan, stop applying. See [Plans and limits compared](/help/billing/plans-and-limits/) and [Change your plan or switch to yearly billing](/help/billing/upgrade-downgrade/).

Only workspace owners and admins can choose a plan. If you're an editor or viewer, ask one of them. Anyone except the owner can also leave the workspace from the **Your plan has ended** screen, as long as they belong to another workspace too. Other workspaces you belong to have their own plans and aren't affected.

## Keep a copy of your data

Until the workspace is deleted, its owners and admins can download a copy of its data, even while the app is locked: select **Download my data** on the **Your plan has ended** screen, or open **Settings** and go to **Privacy & data**. They get a JSON file with the workspace's codes, folders, templates, domains, feedback responses and daily scan totals, plus its members, invites and subscriptions. Each code lists the files it uses, but uploaded files aren't included, and neither are detailed scan records, so keep your own copies of anything important. Editors and viewers can download a file too, but it only has their own profile, memberships and support messages. See [Export your data or delete your account](/help/account/export-or-delete-data/).

Don't want to wait a year? You can delete your account on the same tab. Workspaces where you're the only member are deleted with it.

## Payment problems

If a renewal payment fails, your plan doesn't end straight away. It stays active for a grace period while the payment is tried again, and a banner asks you to update your payment method. If the payment still can't be taken and the subscription ends, everything above applies. See [Invoices, receipts and VAT](/help/billing/invoices-and-vat/).

> Tip: For things that will be on display for years and never change, such as the WiFi code on your wall, a static code is a safe choice. See [Static vs dynamic QR codes: which should I use?](/help/getting-started/static-vs-dynamic/)
