import fs from "node:fs";
import { NextResponse } from "next/server";
import { artwork, isLight } from "../../../lib/artwork";
import { designOf, isRoomSeed, readingRoom } from "../../../lib/reading-room";
import { isScene, scene } from "../../../lib/scenes";

const drawing = (svg: string) =>
  new NextResponse(svg, {
    headers: {
      "Content-Type": "image/svg+xml",
      "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
    },
  });

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const asked = query.get("luz");
  const light = isLight(asked) ? asked : undefined;
  const design = designOf(query.get("diseno"));
  if (design) return drawing(readingRoom(design.seed, light, design));
  const room = query.get("sala");
  if (isRoomSeed(room)) return drawing(readingRoom(Number(room), light));

  const named = query.get("escena");
  if (isScene(named)) return drawing(scene(named, light));

  // The operator's own picture stands in for the pavilion, not for the rooms.
  const customPath = process.env.AKP_ARTWORK_PATH;
  if (customPath) {
    try {
      if (fs.existsSync(customPath)) {
        const buffer = fs.readFileSync(customPath);
        return new NextResponse(buffer, {
          headers: {
            "Content-Type": "image/jpeg",
            // The operator can replace it at any moment.
            "Cache-Control": "public, max-age=300",
          },
        });
      }
    } catch {
      // The console's own illustration follows.
    }
  }

  return drawing(artwork(light));
}
