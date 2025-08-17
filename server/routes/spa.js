import express from "express";
import fs from "fs";
import path from "path";
import { dirname } from "path";
import { fileURLToPath } from "url";

import pool from "../db/index.js";
import ipfsToHttp from "../utils/ipfsToHttp.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const router = express.Router();

const FRONTEND_URL = process.env.FRONTEND_URL;
const NODE_ENV = process.env.NODE_ENV || "development";

// Paths to the built React app
const distDir = path.join(__dirname, "..", "..", "dist");
const reactBuildPath = path.join(distDir, "index.html");
const assetsDir = path.join(distDir, "assets");

// Cache the template in memory (production only) to avoid blocking reads on every request
let cachedIndexHtml = null;
if (NODE_ENV === "production") {
  try {
    cachedIndexHtml = fs.readFileSync(reactBuildPath, "utf8");
  } catch (readError) {
    console.error("Failed to read index.html at startup:", readError);
  }
}

// Verify that the index.html references assets that actually exist
function assetsExistForHtml(html) {
  try {
    const matches = Array.from(
      String(html).matchAll(/\/(assets\/[A-Za-z0-9._-]+\.(?:js|css))/g),
    );
    for (const match of matches) {
      const relPath = match[1]; // e.g. assets/index-xxxx.js
      const absPath = path.join(distDir, relPath);
      if (!fs.existsSync(absPath)) {
        return false;
      }
    }
    return true;
  } catch (e) {
    return false;
  }
}

function getIndexHtml() {
  // In development, always read fresh to avoid stale asset references
  if (NODE_ENV !== "production") {
    try {
      return fs.readFileSync(reactBuildPath, "utf8");
    } catch (e) {
      console.error("Failed to read index.html:", e);
      return "";
    }
  }

  // In production, use cache when valid; otherwise refresh
  if (cachedIndexHtml && assetsExistForHtml(cachedIndexHtml)) {
    return cachedIndexHtml;
  }
  try {
    const fresh = fs.readFileSync(reactBuildPath, "utf8");
    if (assetsExistForHtml(fresh)) {
      cachedIndexHtml = fresh;
    }
    return fresh;
  } catch (e) {
    console.error("Failed to refresh index.html:", e);
    return cachedIndexHtml || "";
  }
}

// Basic HTML escaping to prevent XSS in injected values
function escapeHtml(text) {
  if (text == null) return "";
  return String(text).replace(
    /[&<>"']/g,
    (m) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[m],
  );
}

// Helper to inject meta tags into HTML
function injectMeta(
  html,
  { title, description, image, url, buttonTitle = "Launch AI Pitchroom" },
) {
  const safeTitle = escapeHtml(title);
  const safeDescription = escapeHtml(description);
  const safeImage = escapeHtml(image);
  const safeUrl = escapeHtml(url);
  const safeButtonTitle = escapeHtml(buttonTitle);

  // Replace <title> tag only
  html = html.replace(
    /<title>[\s\S]*?<\/title>/i,
    `<title>${safeTitle}</title>`,
  );

  // Create new meta tags
  const newMetaTags = [
    `<meta name="description" content="${safeDescription}">`,
    `<meta property="og:title" content="${safeTitle}">`,
    `<meta property="og:description" content="${safeDescription}">`,
    `<meta property="og:image" content="${safeImage}">`,
    `<meta property="og:url" content="${safeUrl}">`,
    `<meta property="twitter:title" content="${safeTitle}">`,
    `<meta property="twitter:description" content="${safeDescription}">`,
    `<meta property="twitter:image" content="${safeImage}">`,
    `<meta name="fc:frame" content='{
    "version": "next",
    "imageUrl": "${safeImage}",
    "button": {
      "title": "Play ${safeButtonTitle} 🎵
",
      "action": {
        "type": "launch_frame",
        "name": "AI Pitchroom",
        "url": "${safeUrl}",
        "splashImageUrl": "${safeImage}",
        "splashBackgroundColor": "#000000"
      }
    }
  }'>`,
  ].join("\n    ");

  // Only remove specific meta tags we want to replace, not all meta tags
  const specificTagsToRemove = [
    'name="description"',
    'property="og:title"',
    'property="og:description"',
    'property="og:image"',
    'property="og:url"',
    'property="twitter:title"',
    'property="twitter:description"',
    'property="twitter:image"',
    'name="fc:frame"',
  ];

  // Remove only the specific meta tags we want to replace
  specificTagsToRemove.forEach((attr) => {
    const escapedAttr = attr.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // More precise regex to only match meta tags with this specific attribute
    const regex = new RegExp(`<meta\\s+[^>]*${escapedAttr}[^>]*>`, "gi");
    html = html.replace(regex, "");
  });

  // Insert new meta tags after the existing og:title tag
  if (html.includes('property="og:title"')) {
    // Find the og:title tag and insert after it
    html = html.replace(
      /(<meta\s+[^>]*property="og:title"[^>]*>)/i,
      `$1\n    ${newMetaTags}`,
    );
  } else {
    // If no og:title exists, insert after charset
    html = html.replace(/(<meta\s+charset=[^>]*>)/i, `$1\n    ${newMetaTags}`);
  }

  return html;
}

// Home route - serve the React app for the root path
router.get("/", (req, res) => {
  const html = getIndexHtml();
  if (html) return res.send(html);
  return res.sendFile(reactBuildPath);
});

// Music route with dynamic meta tags
router.get("/music/:id", async (req, res) => {
  try {
    const id = req.params.id;

    // Validate UUID format early to avoid unnecessary DB work
    const isUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        id,
      );

    let cover = null;
    let title = null;

    if (isUuid) {
      try {
        const query = `
            SELECT             
              mg.metadata                        
            FROM music_generations mg            
            WHERE mg.id = $1::uuid
          `;

        const result = await pool.query(query, [id]);
        if (result.rows.length > 0) {
          const metadata = result.rows[0].metadata;
          cover = metadata?.cover;
          title = metadata?.title;
        }
      } catch (error) {
        console.error("Error fetching music generation:", error);
      }
    }

    const meta = {
      title: title || `Music Track ${escapeHtml(id)}`,
      description: `Listen to amazing music track ${escapeHtml(id)} on AI Pitchroom!`,
      image: ipfsToHttp(cover) || "https://aishark.fun/fav.png",
      url: `${FRONTEND_URL}/music/${encodeURIComponent(id)}`,
      buttonTitle: title || "Launch AI Pitchroom",
    };

    const htmlTemplate = getIndexHtml();
    const html = injectMeta(htmlTemplate, meta);
    return res.send(html);
  } catch (err) {
    console.error("Error serving music route:", err);
    // Fallback to default SPA
    return res.sendFile(reactBuildPath);
  }
});

export default router;
