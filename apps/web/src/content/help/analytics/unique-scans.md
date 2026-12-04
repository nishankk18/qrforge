---
title: "Why are unique scans lower than total scans?"
description: "Total scans count every scan. Unique scans count each device once per code per day. Here is how we count them without storing IP addresses."
topic: analytics
order: 2
popular: true
updated: 2026-09-26
---

**Total scans** counts every time a code is scanned. **Unique scanners** counts each device only once per code, per day. When people scan the same code more than once, the total goes up but the unique count doesn't. That's why unique is almost always lower.

People scan again for all sorts of reasons:

- They scanned, got distracted, and scanned again later that day.
- A guest scans a menu when they sit down, and again to order dessert.
- Someone scans again to show the page to a friend.

## How we count unique scans privately

We don't use cookies to count scanners, and we never store IP addresses.

When a scan comes in, we combine the network address, the browser details, the code and the date, and run them through a one-way function with a secret key. We keep only a short piece of the result as an anonymous visitor id. It can't be turned back into an IP address, and it changes every day. So nobody, including us, can follow a person from one day to the next, or across your codes.

## What that means for your numbers

- **Unique is counted per day.** Someone who scans on Monday and again on Tuesday counts as unique on both days. Over a longer range, unique scanners is the sum of each day's unique scanners, not the number of different people.
- **Unique is counted per code.** One person who scans two of your codes counts once for each code.
- **It can undercount a little.** Two people on the same WiFi with the same phone model and browser version can look like one visitor on that day.
- **It can overcount a little.** If someone's phone switches from WiFi to mobile data between scans, they can look like two visitors.

Treat unique scanners as a good estimate of how many people you reach, and total scans as a measure of activity.

> Note: Unique scans are part of full analytics, on Advanced, Professional and the free trial. See [Read your scan analytics](/help/analytics/reading-analytics/).

More about how we handle data: [Export your data or delete your account](/help/account/export-or-delete-data/).
