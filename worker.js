
const WP_API = "https://rajbariexpress.com/wp-json/wp/v2/posts";

const ALLOWED_ORIGIN = "*";
const PER_PAGE = 100;
const BACKFILL_PAGES_PER_RUN = 5;

// WordPress থেকে সংবাদ সংগ্রহ
async function fetchWordPressPosts(page, order = "asc") {
  const url = new URL(WP_API);

  url.searchParams.set("status", "publish");
  url.searchParams.set("orderby", "date");
  url.searchParams.set("order", order);
  url.searchParams.set("page", String(page));
  url.searchParams.set("per_page", String(PER_PAGE));
  url.searchParams.set("_embed", "1");

  const response = await fetch(url.toString(), {
    headers: {
      Accept: "application/json"
    }
  });

  if (!response.ok) {
    throw new Error(
      `WordPress API Error: ${response.status}`
    );
  }

  return {
    posts: await response.json(),
    totalPages:
      Number(response.headers.get("X-WP-TotalPages")) || 1
  };
}

// Database-এ সংবাদ সংরক্ষণ
async function savePosts(db, posts) {
  if (!posts.length) return;

  const statements = posts.map(post => {
    const featuredImage =
      post._embedded?.["wp:featuredmedia"]?.[0]?.source_url || "";

    return db.prepare(`
      INSERT INTO archive_posts (
        id,
        date_gmt,
        modified_gmt,
        title,
        excerpt,
        content,
        link,
        slug,
        featured_image,
        author,
        categories
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)

      ON CONFLICT(id) DO UPDATE SET
        date_gmt = excluded.date_gmt,
        modified_gmt = excluded.modified_gmt,
        title = excluded.title,
        excerpt = excluded.excerpt,
        content = excluded.content,
        link = excluded.link,
        slug = excluded.slug,
        featured_image = excluded.featured_image,
        author = excluded.author,
        categories = excluded.categories,
        updated_at = CURRENT_TIMESTAMP
    `).bind(
      post.id,
      post.date_gmt,
      post.modified_gmt,
      post.title?.rendered || "",
      post.excerpt?.rendered || "",
      post.content?.rendered || "",
      post.link || "",
      post.slug || "",
      featuredImage,
      post.author || 0,
      JSON.stringify(post.categories || [])
    );
  });

  await db.batch(statements);
}

// Database metadata
async function getMeta(db, key, fallback = null) {
  const result = await db.prepare(
    "SELECT value FROM archive_meta WHERE key = ?"
  ).bind(key).first();

  return result?.value ?? fallback;
}

async function setMeta(db, key, value) {
  await db.prepare(`
    INSERT INTO archive_meta (key, value)
    VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).bind(key, String(value)).run();
}

// সব পুরোনো সংবাদ আমদানি
async function backfillArchive(db) {
  let page = Number(
    await getMeta(db, "backfill_page", "1")
  );

  for (
    let i = 0;
    i < BACKFILL_PAGES_PER_RUN;
    i++
  ) {
    const result = await fetchWordPressPosts(page, "asc");

    await savePosts(db, result.posts);

    console.log(
      `Backfill page ${page}: ${result.posts.length} posts`
    );

    if (
      result.posts.length === 0 ||
      page >= result.totalPages
    ) {
      await setMeta(db, "backfill_status", "complete");
      await setMeta(db, "backfill_page", page);

      console.log("Historical archive completed.");

      return true;
    }

    page++;

    await setMeta(db, "backfill_page", page);
  }

  await setMeta(db, "backfill_status", "running");

  return false;
}

// নতুন সংবাদ আপডেট
async function syncLatestPosts(db) {
  const result = await fetchWordPressPosts(1, "desc");

  await savePosts(db, result.posts);

  console.log(
    `Latest sync completed: ${result.posts.length} posts`
  );
}

// Cron Worker
async function runScheduled(env) {
  if (!env.DB) {
    throw new Error("D1 Database binding DB is missing.");
  }

  let status = await getMeta(
    env.DB,
    "backfill_status",
    "pending"
  );

  if (status !== "complete") {
    const completed = await backfillArchive(env.DB);

    if (!completed) {
      console.log("Historical backfill is still running.");
      return;
    }
  }

  await syncLatestPosts(env.DB);
}

// JSON Response
function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Cache-Control": "public, max-age=60"
    }
  });
}

export default {
  // Website API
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

    if (url.pathname.startsWith("/api/") &&
        request.method !== "GET") {
      return jsonResponse(
        { error: "Method not allowed" },
        405
      );
    }

    // API Health
    if (url.pathname === "/api/health") {
      return jsonResponse({
        status: "ok",
        database: Boolean(env.DB),
        archive: "Rajbari Express Archive"
      });
    }

    // Archive Posts API
    if (url.pathname === "/api/posts") {
      if (!env.DB) {
        return jsonResponse(
          { error: "Database binding missing" },
          500
        );
      }

      const page = Math.max(
        1,
        Number(url.searchParams.get("page")) || 1
      );

      const perPage = Math.min(
        100,
        Math.max(
          1,
          Number(url.searchParams.get("per_page")) || 12
        )
      );

      const offset = (page - 1) * perPage;

      try {
        const totalResult = await env.DB.prepare(
          "SELECT COUNT(*) AS total FROM archive_posts"
        ).first();

        const result = await env.DB.prepare(`
          SELECT
            id,
            date_gmt,
            modified_gmt,
            title,
            excerpt,
            content,
            link,
            slug,
            featured_image,
            author,
            categories
          FROM archive_posts
          ORDER BY date_gmt DESC
          LIMIT ? OFFSET ?
        `).bind(perPage, offset).all();

        const total = Number(totalResult?.total || 0);

        return jsonResponse({
          total,
          total_pages: Math.ceil(total / perPage),
          page,
          per_page: perPage,
          posts: result.results || []
        });

      } catch (error) {
        return jsonResponse({
          error: "Database query failed",
          message: error.message
        }, 500);
      }
    }

    // Static website assets
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response("Not Found", {
      status: 404
    });
  },

  // Automatic 5-minute sync
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(
      runScheduled(env).catch(error => {
        console.error("Archive sync failed:", error);
      })
    );
  }
};
