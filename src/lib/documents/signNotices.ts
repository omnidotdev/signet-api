import type { CompletionEmail } from "../email/completionEmail.ts";
import type { SignatureRequestEmail } from "../email/signatureRequestEmail.ts";
import type {
  SignedReceiptEmail,
  SignerProgressEmail,
} from "../email/signProgressEmail.ts";
import type { SignResult } from "./documentService.ts";

export type SignNotice =
  | { kind: "request"; email: SignatureRequestEmail }
  | { kind: "completion"; email: CompletionEmail }
  | { kind: "receipt"; email: SignedReceiptEmail }
  | { kind: "progress"; email: SignerProgressEmail };

const sameEmail = (a: string | null, b: string | null) =>
  a !== null && b !== null && a.toLowerCase() === b.toLowerCase();

/**
 * The emails a signature sets off. While others still have to sign, the signer
 * gets a receipt, the sender hears who signed and who is left, and in a
 * sequential flow the next signer gets their link (a sender who signs next,
 * such as one countersigning, gets only that link). Once everyone has signed,
 * every signer and the sender get the finished document
 */
export const signNotices = (
  result: SignResult,
  appBaseUrl: string,
  options?: {
    /**
     * the document holds a sensitive value: completion emails link to it and
     * never attach it
     */
    protected?: boolean;
  },
): SignNotice[] => {
  if (!result.ok) return [];
  const notices: SignNotice[] = [];

  if (result.notifySigner?.email) {
    notices.push({
      kind: "request",
      email: {
        to: result.notifySigner.email,
        signerName: result.notifySigner.name,
        documentName: result.notifySigner.documentName,
        signUrl: `${appBaseUrl}/sign/${result.notifySigner.signToken}`,
      },
    });
  }

  if (result.progress) {
    const { documentName, ownerEmail, signer, waitingOn } = result.progress;
    if (signer.email) {
      notices.push({
        kind: "receipt",
        email: {
          to: signer.email,
          signerName: signer.name,
          documentName,
          viewUrl: `${appBaseUrl}/sign/${signer.signToken}`,
        },
      });
    }
    // a sender signing their own document already knows, and a sender who
    // signs next hears it from their own signing link
    if (
      ownerEmail &&
      !sameEmail(ownerEmail, signer.email) &&
      !sameEmail(ownerEmail, result.notifySigner?.email ?? null)
    ) {
      notices.push({
        kind: "progress",
        email: {
          to: ownerEmail,
          signerName: signer.name,
          documentName,
          waitingOn,
          manageUrl: `${appBaseUrl}/documents/${result.documentId}`,
        },
      });
    }
  }

  if (result.completion) {
    const { documentName, ownerEmail, signers } = result.completion;
    for (const s of signers) {
      if (!s.email) continue;
      notices.push({
        kind: "completion",
        email: {
          to: s.email,
          recipientName: s.name,
          documentName,
          downloadUrl: `${appBaseUrl}/sign/${s.signToken}`,
          protected: options?.protected === true,
        },
      });
    }
    // the sender, when they are not themselves a signer already emailed
    if (ownerEmail && !signers.some((s) => sameEmail(s.email, ownerEmail))) {
      notices.push({
        kind: "completion",
        email: {
          to: ownerEmail,
          recipientName: "there",
          documentName,
          downloadUrl: `${appBaseUrl}/documents/${result.documentId}`,
          protected: options?.protected === true,
        },
      });
    }
  }

  return notices;
};
