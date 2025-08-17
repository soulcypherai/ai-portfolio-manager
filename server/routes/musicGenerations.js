import express from "express";

import pool from "../db/index.js";
import { verifyJWTMiddleware } from "../middleware/auth.js";

const router = express.Router();

/**
 * GET /api/music-generations/:id
 * Get specific music generation by id (NOT GUARDED)
 */
router.get("/:id", async (req, res, next) => {
  try {
    const { id } = req.params;

    const query = `
      SELECT 
        mg.id::text as id,
        mg.user_id,
        mg.avatar_id,
        mg.session_id,
        mg.generation_type,
        mg.input_lyrics,
        mg.input_genres,
        mg.input_audio_url,
        mg.reference_audio_url,
        mg.output_audio_url,
        mg.fal_request_id,
        mg.status,
        mg.error_message,
        mg.created_at,
        mg.completed_at,
        mg.updated_at,
        mg.is_coined,
        mg.coin_address,
        mg.metadata,
        -- User information (join with User table)
        u.wallet_address,
        u.pfp_url,
        u.handle,
        -- Avatar information (join with AvatarPersona table)
        ap.name as avatar_name,
        ap.image_url as avatar_image_url,
        ap.description as avatar_description
      FROM music_generations mg
      LEFT JOIN "User" u ON mg.user_id::text = u.id::text
      LEFT JOIN "AvatarPersona" ap ON mg.avatar_id::text = ap.id::text
      WHERE mg.id::text = $1
    `;

    const result = await pool.query(query, [id]);

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: "Music generation not found",
      });
    }

    res.json({
      success: true,
      data: result.rows[0],
    });
  } catch (error) {
    console.error("Error fetching music generation:", error);
    res.status(500).json({
      success: false,
      error: "Failed to fetch music generation",
      details: error.message,
    });
  }
});

/**
 * GET /api/music-generations/user/:user_id
 * Get all music generations for a specific user (GUARDED)
 */
router.get("/user/:user_id", verifyJWTMiddleware, async (req, res, next) => {
  try {
    const { user_id } = req.params;
    const { page = 1, limit = 20 } = req.query;
    const offset = (page - 1) * limit;

    // Count total records for user
    const countQuery = `
      SELECT COUNT(*) as total
      FROM music_generations mg
      LEFT JOIN "User" u ON mg.user_id::text = u.id::text
      LEFT JOIN "AvatarPersona" ap ON mg.avatar_id::text = ap.id::text
      WHERE mg.user_id = $1
    `;

    const countResult = await pool.query(countQuery, [user_id]);
    const total = parseInt(countResult.rows[0].total);

    // Get user's music generations
    const dataQuery = `
      SELECT 
        mg.id::text as id,
        mg.user_id,
        mg.avatar_id,
        mg.session_id,
        mg.generation_type,
        mg.input_lyrics,
        mg.input_genres,
        mg.input_audio_url,
        mg.reference_audio_url,
        mg.output_audio_url,
        mg.fal_request_id,
        mg.status,
        mg.error_message,
        mg.created_at,
        mg.completed_at,
        mg.updated_at,
        mg.is_coined,
        mg.coin_address,
        mg.metadata,
        -- User information (join with users table)
        u.wallet_address,
        u.pfp_url,
        u.handle,
        -- Avatar information (join with avatar_personas table)
        ap.name as avatar_name,
        ap.image_url as avatar_image_url,
        ap.description as avatar_description
      FROM music_generations mg
      LEFT JOIN "User" u ON mg.user_id::text = u.id::text
      LEFT JOIN "AvatarPersona" ap ON mg.avatar_id::text = ap.id::text
      WHERE mg.user_id = $1
      ORDER BY mg.created_at DESC
      LIMIT $2 OFFSET $3
    `;

    const dataResult = await pool.query(dataQuery, [user_id, limit, offset]);

    res.json({
      success: true,
      data: dataResult.rows,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    console.error("Error fetching user music generations:", error);
    res.status(500).json({
      success: false,
      error: "Failed to fetch user music generations",
    });
  }
});

/**
 * PUT /api/music-generations/:id/coin
 * Update music generation with coin information after successful coin creation (GUARDED)
 */
router.put("/:id/coin", verifyJWTMiddleware, async (req, res, next) => {
  try {
    const { id } = req.params;
    const { coinAddress, metadata } = req.body;

    // Validate required fields
    if (!coinAddress) {
      return res.status(400).json({
        success: false,
        error: "Coin address is required",
        body: req.body,
      });
    }

    if (!metadata || !metadata.title || !metadata.cover) {
      return res.status(400).json({
        success: false,
        error: "Metadata with title and cover is required",
      });
    }

    // Sanitize and augment metadata with optional chainId
    const safeMetadata = {
      title: String(metadata.title),
      cover: String(metadata.cover),
      ...(metadata.chainId ? { chainId: Number(metadata.chainId) } : {}),
    };

    // Update the music generation with coin information
    const updateQuery = `
      UPDATE music_generations 
      SET 
        is_coined = TRUE,
        coin_address = $1,
        metadata = $2,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = $3
      RETURNING *
    `;

    const result = await pool.query(updateQuery, [
      coinAddress,
      JSON.stringify(safeMetadata),
      id,
    ]);

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: "Music generation not found",
      });
    }

    console.log(
      `🎯 Music generation ${id} marked as coined with address: ${coinAddress}`,
    );

    res.json({
      success: true,
      data: result.rows[0],
      message: "Music generation successfully marked as coined",
    });
  } catch (error) {
    console.error("Error updating music generation with coin info:", error);
    res.status(500).json({
      success: false,
      error: "Failed to update music generation with coin information",
      details: error.message,
    });
  }
});

export default router;
