
const WP_API = "https://rajbariexpress.com/wp-json/wp/v2/posts";
const ARCHIVE_BEFORE = "2026-12-04T00:00:00";
const ALLOWED_ORIGIN = "*";

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Cache-Control": "public, max-age=60",
      ...extraHeaders
    }
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, {
        headers: {
          "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
          "Access-Control-Allow-Methods": "GET, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type"
        }
      });
    }

    if (url.pathname === "/api/posts") {
      if (request.method !== "GET") {
        return jsonResponse({ error: "Method not allowed" }, 405);
      }

      const page = Math.max(1, Number(url.searchParams.get("page")) || 1);
      const perPage = Math.min(
        100,
        Math.max(1, Number(url.searchParams.get("per_page")) || 12)
      );

      const wpUrl = new URL(WP_API);
      wpUrl.searchParams.set("status", "publish");
      wpUrl.searchParams.set("before", ARCHIVE_BEFORE);
      wpUrl.searchParams.set("orderby", "date");
      wpUrl.searchParams.set("order", "desc");
      wpUrl.searchParams.set("page", String(page));
      wpUrl.searchParams.set("per_page", String(perPage));
      wpUrl.searchParams.set("_embed", "1");

      try {
        const response = await fetch(wpUrl.toString(), {
          headers: { "Accept": "application/json" }
        });

        if (!response.ok) {
          return jsonResponse({
            error: "WordPress API request failed",
            upstream_status: response.status
          }, 502);
        }

        const posts = await response.json();

        const result = posts.map(post => ({
          id: post.id,
          date_gmt: post.date_gmt,
          title: post.title?.rendered || "",
          excerpt: post.excerpt?.rendered || "",
          content: post.content?.rendered || "",
          link: post.link || "",
          slug: post.slug || "",
          featured_image:
            post._embedded?.["wp:featuredmedia"]?.[0]?.source_url || ""
        }));

        return jsonResponse({
          total: Number(response.headers.get("X-WP-Total")) || 0,
          total_pages: Number(response.headers.get("X-WP-TotalPages")) || 1,
          page,
          per_page: perPage,
          posts: result
        });
      } catch (error) {
        return jsonResponse({
          error: "Could not connect to WordPress",
          message: error.message
        }, 502);
      }
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response("Not Found", { status: 404 });
  }
};
