---
title: "Export your scans to CSV"
description: "Download a spreadsheet with one row per scan for any code and date range, to analyse or combine with your other data."
topic: analytics
order: 4
popular: false
updated: 2026-09-26
plans: [advanced, professional]
---

A CSV export gives you one row per scan. You can open it in Excel, Google Sheets, Numbers or any other spreadsheet app.

Available on Advanced and Professional, and during the free trial.

## Steps

1. Open **Analytics** in the sidebar.
2. If you only want one code's scans, pick that code.
3. Choose the date range.
4. Select **Export CSV**. The file downloads to your computer.

## What's in the file

| Column | Meaning |
|---|---|
| timestamp | When the scan happened, in UTC |
| code_id | The code's internal id |
| code_name | The code's name |
| code_slug | The end of the code's short link, such as `spring-menu` |
| country | Two-letter country code |
| region | Region or state, when known |
| city | City, when known |
| device | mobile, tablet, desktop or other |
| os | Operating system, such as iOS or Android |
| browser | Browser, such as Safari or Chrome |
| language | The phone's language, such as en |
| unique | Whether this was the device's first scan of the code that day |
| variant | Which destination the scan was sent to, when the code uses smart redirects |

The file doesn't contain visitor ids or IP addresses. We don't store IP addresses at all. See [Why are unique scans lower than total scans?](/help/analytics/unique-scans/)

## Good to know

- You can export any range of up to 12 months. Detailed scan records are kept for 13 months.
- Times are in UTC. To see local times, add or subtract your time zone's offset in your spreadsheet.
- If your workspace was on Starter and passed 10,000 scans in a month, scans after that point weren't recorded in detail, so they aren't in the export.
- Location is approximate, because it comes from the phone's network.

> Tip: Running an A/B split? Make a pivot table on the variant column to compare how many scans each destination got. See [Redirect by country, device, language or time](/help/dynamic/smart-redirects/).
