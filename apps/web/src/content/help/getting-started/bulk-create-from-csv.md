---
title: "Create many codes at once from a CSV file"
description: "Upload a spreadsheet to create up to 100 (Advanced) or 500 (Professional) codes in one go, then download them all as a ZIP file."
topic: getting-started
order: 5
popular: false
updated: 2026-09-27
plans: [advanced, professional]
---

Bulk create turns each row of a spreadsheet into a QR code. It's ideal for table numbers, product labels, staff cards or one code per shop.

| Plan | Rows per upload |
|---|---|
| Starter | Not included |
| Advanced | 100 |
| Professional | 500 |

Codes you create in bulk count toward your plan's code limits, just like any other code. Bulk creation is also included in the free trial.

## Steps

1. Open **Bulk create** in the sidebar.
2. Download the CSV template and open it in Excel, Google Sheets, Numbers or any spreadsheet app.
3. Add one row per code, then save or export the file as CSV.
4. Upload the file. If your column names don't match the template, match each column to the right field in the mapping step.
5. Check the preview. Every row is checked before anything is created, and rows with a problem show the reason.
6. Create the codes. When they're ready, download a ZIP file with every code as PNG or SVG.

## Columns

| Column | What to put in it |
|---|---|
| name | A name you'll recognise, such as "Table 12". Required. |
| type | The QR type, such as `url` for a Website URL code. |
| mode | `dynamic` or `static`. Leave it empty to use the type's usual mode. WiFi codes must be `static`. vCard, Event and Text codes can be either. Every other type must be `dynamic`. |
| url | The web address, for Website URL codes. |
| folder | Optional. The name of one of your folders. |
| tags | Optional. Up to 10 tags, each up to 32 characters, separated by semicolons, for example `spring;window`. This is how you add tags to codes. |

Website URL codes are the simplest to create in bulk. Other types need the fields for that type, such as a phone number for Phone codes. The mapping step shows which fields each type needs.

Here's an example with two rows:

```csv
name,type,mode,url,folder,tags
Table 1,url,dynamic,https://example.com/menu?table=1,Restaurant,tables
Table 2,url,dynamic,https://example.com/menu?table=2,Restaurant,tables
```

## Tips

- For vCard, Event and Text codes, use `dynamic` for anything that might change later. You can't switch a code from static to dynamic after it's created, and a printed static code can't be changed or switched off.
- If some rows have problems, the other rows are still created. Fix the rows that failed and upload just those again.
- Over your plan's row limit? Split the file into smaller files and upload them one after the other.
- You can change the design of any code afterwards, or apply a template. See [Save designs as templates and use a brand kit](/help/designing/templates-and-brand-kit/).

> Note: If a file would take you over your plan's limit for dynamic or static codes, the extra codes can't be created. See [Plans and limits compared](/help/billing/plans-and-limits/).
