---
title: "Redirect by country, device, language or time"
description: "Send people to different pages from one Website URL code, based on country, phone, language, time of day, or an A/B split."
topic: dynamic
order: 5
popular: false
updated: 2026-09-26
plans: [professional]
---

Smart redirects let one printed code send different people to different web pages. Visitors from France can get your French site, iPhone users your App Store page, and lunchtime scanners your lunch menu.

Available on Professional.

> Note: Smart redirects work on dynamic **Website URL** codes. Landing page types, such as Menu or PDF, always show their page. They still respect pausing, expiry dates and passwords.

## Set up a rule

1. Open a dynamic Website URL code and go to the **Rules** tab.
2. Under **Smart redirects**, add one or more rules, each with its own destination.
3. Select **Save**. Anyone who doesn't match a rule goes to the code's main destination.

## Rule types

| Rule | How it decides | Example |
|---|---|---|
| Time schedule | Day of the week and time, in a time zone you choose | Mon to Fri, 11:00 to 15:00: lunch menu |
| By country | The country the phone is connecting from | France and Belgium: French website |
| By device | iPhone, Android phone or tablet, or computer | iPhone: App Store page |
| By language | The languages set on the phone, in order of preference | German: German website |
| A/B test | Random, based on each page's share | Half to page A, half to page B |

**Time schedule.** Select **Add time window** for each period, up to 20. A window can run past midnight, for example from 22:00 to 02:00. It stops at the end time you set.

**By country.** Select **Add country rule**, pick one or more countries and enter the page to send them to. The country comes from the phone's network, so it's approximate. Travellers and people using a VPN may be placed in another country.

**By device.** Enter a page for **iPhone and iPad**, **Android** or **Computer**. Leave a field empty to use your main link for that device.

> Note: Most iPads identify themselves as computers when they open a link, so they get the **Computer** page, not the **iPhone and iPad** page. Only iPads set to request mobile websites get the iPhone page. If iPad users should land on the App Store too, enter the App Store page for **Computer** as well. Computers then get that page too.

**By language.** Select **Add language rule** and pick one or more languages. We go through the phone's languages in its order of preference and use the first one that has a rule. For example, a phone set to French and then German gets your German page if you only have a German rule.

**A/B test.** Add 2 to 5 pages, each with a share from 1 to 100, or select **Split evenly**. Shares are relative, so 1 and 1 gives the same even split as 50 and 50. To compare results, [export your scans](/help/analytics/export-csv/): the variant column shows which page each scan got.

## Which rule wins?

Rules are checked in this order, and the first one that matches wins:

1. Time schedule
2. By country
3. By device
4. By language
5. A/B test
6. Main destination

So if a French iPhone user scans during one of your scheduled windows, the schedule rule applies.

> Tip: Test every rule before printing. Changing your phone's language, or asking a colleague with a different phone to scan, is a quick way to check.
