import type { EmailAttachment } from "@omnidotdev/providers/notifications";
import { pdfFileName } from "../http/downloadName.ts";
import describeError from "../logging/describeError.ts";
import { notifications } from "../providers/index.ts";
import { emailShell, escapeHtml } from "./shell.ts";

export interface CompletionEmail {
  to: string;
  recipientName: string;
  documentName: string;
  /** where this recipient can view and download the finished document */
  downloadUrl: string;
  /**
   * the document holds a sensitive value (a tax ID): nothing is attached, and
   * the link asks the recipient to sign in or confirm a one-time code
   */
  protected?: boolean;
}

/** The finished files to attach: the sealed PDF and its certificate */
export interface CompletionFiles {
  signedPdf: Uint8Array;
  certificatePdf: Uint8Array | null;
}

const renderBody = (input: CompletionEmail, attached: boolean): string =>
  emailShell({
    title: `Signed: ${escapeHtml(input.documentName)}`,
    heading: "Signing complete",
    body: `<p style="margin:0;">Hi ${escapeHtml(input.recipientName)}, <strong>${escapeHtml(input.documentName)}</strong> has been signed by everyone.${
      attached
        ? " The signed document and its Certificate of Completion are attached."
        : input.protected
          ? " It holds sensitive information, so it is not attached. Open it in Signet to download it: you will be asked to sign in or to enter a one-time code we email you."
          : ""
    }</p>`,
    button: { url: input.downloadUrl, label: "View signed document" },
    note: "The document carries a verifiable signature, a trusted timestamp, and a provenance trail.",
  });

/** The attachments for a finished document */
export const completionAttachments = (
  documentName: string,
  files: CompletionFiles,
): EmailAttachment[] => {
  return [
    {
      filename: pdfFileName(documentName),
      content: files.signedPdf,
      contentType: "application/pdf",
    },
    ...(files.certificatePdf
      ? [
          {
            filename: pdfFileName(documentName, "certificate"),
            content: files.certificatePdf,
            contentType: "application/pdf",
          },
        ]
      : []),
  ];
};

/**
 * Email a party that a document is fully signed, with the signed PDF and its
 * certificate attached when available. If the attached send is refused (for
 * example a document too large to attach), the email goes out again with the
 * link only, so nobody misses the notice. Best-effort: a delivery failure is
 * logged and swallowed so sealing never fails on email.
 */
export const sendCompletionEmail = async (
  input: CompletionEmail,
  files?: CompletionFiles | null,
): Promise<void> => {
  // a document holding a sensitive value is never attached, whatever was passed
  const attachable = input.protected ? null : files;
  const send = (attached: boolean) =>
    notifications.sendEmail({
      to: input.to,
      subject: `Signed: ${input.documentName}`,
      body: renderBody(input, attached),
      html: true,
      ...(attached && attachable
        ? { attachments: completionAttachments(input.documentName, attachable) }
        : {}),
    });
  try {
    if (attachable) {
      const result = await send(true);
      if (result.success) return;
      // the provider logs why: its error can name the recipient
      console.warn(
        "[signet] completion email with attachments refused, sending the link only",
      );
    }
    const result = await send(false);
    if (!result.success)
      console.warn("[signet] completion email refused by the provider");
  } catch (err) {
    console.warn("[signet] completion email failed", describeError(err));
  }
};
