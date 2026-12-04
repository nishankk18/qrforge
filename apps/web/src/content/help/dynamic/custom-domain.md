---
title: "Use your own short domain"
description: "Show your own domain, such as qr.yourbrand.com, in your dynamic codes' short links. Step-by-step DNS setup and status check."
topic: dynamic
order: 6
popular: false
updated: 2026-09-27
plans: [professional]
---

By default, dynamic codes use our short domain. On Professional, you can use a domain you own instead, such as `qr.yourbrand.com`. People see your brand when their camera shows the link, which makes it more trustworthy.

Available on Professional, with one domain per workspace. Only workspace admins and owners can add a domain.

## Before you start

- Use a **subdomain**, such as `qr.yourbrand.com` or `go.yourbrand.com`, not your main domain. Your website stays where it is.
- You need access to your domain's DNS settings. These are usually with the company you bought the domain from, or your web host.

## Steps

1. In the app, open **Domains**. Under **Add a domain**, enter your subdomain, for example `qr.yourbrand.com`, and select **Add domain**.
2. Your domain appears with the status **Waiting for DNS** and a table called **DNS records to add**.
3. Sign in to your DNS provider and add every record in the table:
   - The **CNAME** record named after your subdomain is required. It sends scans of your codes to us.
   - Add any other rows too, such as a **TXT** record for the **Ownership check** or records for **Certificate validation**. They let us confirm the domain is yours and set up its certificate.
   - In the **Name** or **Host** field, many providers want only the subdomain part, for example `qr` instead of `qr.yourbrand.com`.
4. Save the records. If your DNS provider offers a proxy or CDN option for a record, switch it off so the record is DNS only.
5. Back on the **Domains** page, select **Check status**. We check the records and set up a security certificate (HTTPS) for your domain automatically.
6. When the status shows **Active**, your domain is ready to use.

DNS changes can take anywhere from a few minutes to a few hours to spread. If the status still shows **Waiting for DNS**, wait a while and select **Check status** again.

## Use your domain on a code

Choose your domain when you create a dynamic code. Its short link, and the printed pattern, then use your domain.

> Note: The domain is part of the printed pattern. Switching an existing code to another domain changes its pattern, so only do it before you print. Codes that are already printed should keep the domain they were printed with.

## Custom short links

Professional also lets you choose the end of the short link, for example `qr.yourbrand.com/spring-menu`. Use 3 to 32 letters, numbers, hyphens or underscores. Like the domain, it's part of the pattern, so set it before you print.

## Troubleshooting

| Status | What it means | What to do |
|---|---|---|
| Waiting for DNS | We haven't found your records yet, or the certificate is still being set up. | Check the records match the table, wait a little, then select **Check status** again. |
| Not working | We couldn't verify your records. They're missing, or the name points somewhere else. | Check each name and value for typos, and remove any other record for the same subdomain. Then select **Check status**. |

A common mistake is typing the full domain in the **Name** field. Some DNS providers add your domain automatically, which creates `qr.yourbrand.com.yourbrand.com`.

## If your plan ends

Codes on your domain work like every other dynamic code: when your workspace's plan ends, they show a page saying the code has expired until you choose a plan again. Your domain stays set up for the year we keep your workspace, so choosing a plan in that time brings your links back as they were. If the workspace is deleted after that year, the domain is removed from our service too, and you can delete its DNS records. See [What happens when my trial or plan ends?](/help/billing/when-your-plan-ends/)

## Removing a domain

To remove a domain, select **Delete** next to it on the **Domains** page and confirm. Before you do, make sure no printed codes use it. Codes that used the domain switch to our short domain, so download them again before your next print run. Printed copies that show your domain stop working.
