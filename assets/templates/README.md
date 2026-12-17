# Built-in templates

Forms Signet offers to every account as built-in templates.

| Template id | Form                                                                                         | Source                                    | SHA-256                                                            |
| ----------- | -------------------------------------------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------ |
| `w9`        | IRS Form W-9 (Rev. March 2024), Request for Taxpayer Identification Number and Certification | `https://www.irs.gov/pub/irs-pdf/fw9.pdf` | `2d420cbb4123dcf1fb82595b2359cfbb5d81f00b9df9d359fcc7af361d093f53` |

IRS forms are works of the US government and are in the public domain. The
file is kept exactly as published; Signet removes its fillable form fields when
it loads the template, so its own fields are the only ones a signer fills.
When the IRS publishes a new revision, replace the file, update the hash, and
check the field positions in `src/lib/documents/builtinTemplates.ts`.
