import { readFile } from "node:fs/promises";
import path from "node:path";

/**
 * GET /api/colab-notebook
 * Streams colab_worker.ipynb as a downloadable notebook so users can upload it directly to Google Colab.
 */
export async function GET() {
  try {
    const filePath = path.resolve(process.cwd(), "colab_worker.ipynb");
    const content = await readFile(filePath, "utf8");
    return new Response(content, {
      status: 200,
      headers: {
        "Content-Type": "application/x-ipynb+json; charset=utf-8",
        "Content-Disposition": 'attachment; filename="colab_worker.ipynb"',
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return Response.json(
      { data: null, error: { code: "not_found", message: "colab_worker.ipynb not found" } },
      { status: 404 },
    );
  }
}
