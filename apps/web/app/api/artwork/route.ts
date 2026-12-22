import fs from "node:fs";
import { NextResponse } from "next/server";
import { artwork, isLight } from "../../../lib/artwork";

export async function GET(request: Request) {
  const light = new URL(request.url).searchParams.get("luz");
  const customPath = process.env.AKP_ARTWORK_PATH;
  if (customPath) {
    try {
      if (fs.existsSync(customPath)) {
        const buffer = fs.readFileSync(customPath);
        return new NextResponse(buffer, {
          headers: {
            "Content-Type": "image/jpeg",
            "Cache-Control":
              "public, max-age=86400, stale-while-revalidate=604800",
          },
        });
      }
    } catch {
      // The console's own illustration follows.
    }
  }

  return new NextResponse(artwork(isLight(light) ? light : undefined), {
    headers: {
      "Content-Type": "image/svg+xml",
      "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
    },
  });
}
