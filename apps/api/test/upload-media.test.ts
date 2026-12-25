import { describe, expect, it } from "vitest";
import { detectUploadMedia, sanitizeUploadName } from "../src/upload-media.js";
import { contentDisposition } from "../src/routes/source-original.js";

const bytes = (text: string) => new TextEncoder().encode(text);

describe("detectUploadMedia", () => {
  it("accepts a file whose content matches its extension", () => {
    expect(detectUploadMedia(bytes("%PDF-1.7\n..."), "a.pdf")).toEqual({
      mediaType: "application/pdf",
      extension: "pdf",
      inline: true,
    });
    expect(
      detectUploadMedia(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1]), "a.DOCX")
        ?.mediaType,
    ).toBe(
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    );
    expect(detectUploadMedia(bytes("# Título\n"), "notes.md")?.mediaType).toBe(
      "text/markdown",
    );
  });

  it("refuses renamed, unknown, empty or binary-in-text files", () => {
    expect(detectUploadMedia(bytes("<html></html>"), "invoice.pdf")).toBeNull();
    expect(detectUploadMedia(bytes("MZ"), "tool.exe")).toBeNull();
    expect(detectUploadMedia(bytes("no extension"), "README")).toBeNull();
    expect(detectUploadMedia(new Uint8Array(), "empty.txt")).toBeNull();
    expect(
      detectUploadMedia(new Uint8Array([0x61, 0x00, 0x62]), "nul.txt"),
    ).toBeNull();
    expect(
      detectUploadMedia(new Uint8Array([0xc3, 0x28]), "invalid-utf8.csv"),
    ).toBeNull();
  });
});

describe("upload names", () => {
  it("keeps only the base name without control characters", () => {
    expect(sanitizeUploadName("../../etc/passwd.pdf")).toBe("passwd.pdf");
    expect(sanitizeUploadName("C:\\Users\\x\\Informe\u0007.pdf")).toBe(
      "Informe.pdf",
    );
    expect(sanitizeUploadName("   ")).toBe("upload");
  });

  it("quotes download names safely with a UTF-8 alternative", () => {
    expect(contentDisposition("inline", 'Informe "Q3" año.pdf')).toBe(
      "inline; filename=\"Informe _Q3_ a_o.pdf\"; filename*=UTF-8''Informe%20%22Q3%22%20a%C3%B1o.pdf",
    );
  });
});
