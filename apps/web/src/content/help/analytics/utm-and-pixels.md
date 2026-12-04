---
title: "Add UTM tags and retargeting pixels"
description: "See QR code visits in Google Analytics with UTM tags, and build ad audiences with a Meta pixel or a Google tag."
topic: analytics
order: 3
popular: false
updated: 2026-09-26
plans: [advanced, professional]
---

Our analytics show scans. UTM tags and pixels connect those scans to the marketing tools you already use.

Available on Advanced and Professional, and during the free trial.

## UTM tags

UTM tags are short labels added to the end of a web address. Tools like Google Analytics read them to tell where a visitor came from. With UTM tags, visits from your flyer show up as their own campaign instead of as direct traffic.

1. Open a dynamic code and go to the **Tracking** tab.
2. Under **UTM tags**, fill in the fields you need:
   - **Source:** where the code is, such as `flyer` or `poster`
   - **Medium:** such as `qr`
   - **Campaign:** such as `spring-sale`
   - **Term** and **Content** (optional): for example, to tell two poster designs apart
3. Select **Save**.

When someone scans, we add the tags to the destination address, like this:

`https://example.com/offers?utm_source=flyer&utm_medium=qr&utm_campaign=spring-sale`

> Tip: Use lower case and the same names across all your codes. Google Analytics treats "Flyer" and "flyer" as different sources.

> Note: UTM tags are added when a code redirects to a web page, such as a Website URL code. Landing pages we host don't need them. Their scans already show up in your analytics here.

## Retargeting pixels

A pixel lets your ad platform recognise people who scanned your code, so you can show them ads later or measure results.

1. Open a dynamic code and go to the **Tracking** tab.
2. Under **Tracking pixels**, add your **Meta Pixel ID** (digits only, from Meta Events Manager), your **Google tag ID** (starting with G-, AW-, GT- or DC-), or both.
3. Select **Save**.

How it works:

- On landing pages, the pixel loads together with the page.
- On redirect codes, such as Website URL, people see a very short loading page that runs the pixel. After a fraction of a second, they continue to your destination.

> Note: Pixels can set cookies and share visit data with Meta or Google. Depending on where you and your visitors are, you may need to tell people about this and ask for their consent. You're responsible for that when you add a pixel.

Related: [Read your scan analytics](/help/analytics/reading-analytics/).
