import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const MAX_PDF_TEXT_BYTES = 20 * 1024 * 1024;

export class PdfExtractionError extends Error {}

/**
 * Extract text with Poppler's pdftotext. PDF is a rendering format; a pure
 * JavaScript parser would add a large dependency for a narrow feature, so this
 * is an optional extractor with an explicit error when it is unavailable.
 */
export async function extractPdfText(path: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync("pdftotext", ["-layout", path, "-"], {
      timeout: 60_000,
      maxBuffer: MAX_PDF_TEXT_BYTES,
      encoding: "utf8",
      windowsHide: true,
    });
    return stdout.replace(/\r\n/g, "\n");
  } catch (error) {
    const err = error as NodeJS.ErrnoException & { stderr?: string; killed?: boolean };
    if (err.code === "ENOENT") {
      throw new PdfExtractionError(
        "PDF text extraction requires pdftotext from Poppler; install poppler and retry",
      );
    }
    if (err.killed) throw new PdfExtractionError("pdftotext timed out after 60s");
    const detail = (err.stderr ?? err.message).trim().slice(0, 2000);
    throw new PdfExtractionError(`pdftotext failed: ${detail || "unknown error"}`);
  }
}
