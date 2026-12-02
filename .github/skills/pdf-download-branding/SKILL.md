---
name: pdf-download-branding
description: "Use when creating or updating any PDF download/export in QR Pago Justo so all generated PDFs share the app branding, headings, and bordered table style."
---

# PDF Download Branding

Keep every PDF download in QR Pago Justo visually consistent with the transaction reports while preserving each report's purpose and data.

## Required appearance

- Use landscape A4 with jsPDF unless the content has a clear reason to use another orientation.
- Reuse `addReportPdfHeader` for the app logo, the `QR Pago Justo` name, report title, and filter/period metadata.
- Give each table a clear Spanish section heading beneath the common PDF header.
- Reuse `drawBorderedPdfTable` for tabular data. It provides the pale-blue header, bordered cells, typography, wrapping, and page-break behavior.
- Keep table margins at 14 mm and size the table to the available page width, as in the existing report exports.
- Use concise, descriptive Spanish column names and keep numeric formatting and source data unchanged.
- Include the active report filters and selected breakdown in the PDF, including selected categories or a selected person when applicable.
- Do not add a summary table or summary-related text to a PDF unless the user explicitly requests it.
- Keep each export's filename and success/error notifications meaningful to that report.

## Implementation guidance

- The existing helpers are in `src/routes/admin.tsx`. Use them for exports in that route; do not recreate their logo, colors, borders, or pagination locally.
- For a PDF export in another module, extract the shared helpers into a suitable shared module or reuse an existing shared PDF utility before adding styling. Do not copy a second implementation.
- Keep report-specific content, filters, rows, and columns specific to the export. Consistency means shared presentation, not identical titles or data.
- Load the logo through the existing helper and preserve explicit error handling for image loading and PDF generation.
- When changing a PDF download, inspect all affected export buttons/call sites and check that they still produce the intended report.

## Verification

- Run `npm run build`.
- Run ESLint for the changed source files. If unrelated pre-existing lint findings prevent a clean result, report them separately rather than formatting unrelated code.
- For visual changes, verify the generated PDF includes the logo, app name, title, section heading, pale-blue table header, borders, and readable page breaks.

## Current PDF exports

The admin route currently provides driver-ranking, transaction-summary, and transaction-detail PDFs. Keep all three aligned with the shared header and table helpers when any of them changes.
