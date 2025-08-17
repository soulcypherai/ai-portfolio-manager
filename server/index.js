// CRITICAL: Import instrument.js first, before any other imports
import cookieParser from "cookie-parser";
import cors from "cors";
import dotenv from "dotenv";
// All other imports after instrument.js
import express from "express";
import { createServer } from "http";
import { dirname } from "path";
import path from "path";
import { Server } from "socket.io";
import { fileURLToPath } from "url";

import pool from "./db/index.js";
// <-- added from second version

// Import DB migrator to ensure schema is up-to-date before server starts
import { migrator } from "./db/migrate.js";
import "./instrument.js";
// Import Sentry from instrument file
import { Sentry } from "./instrument.js";
import { healthMonitor } from "./lib/alerting.js";
import { logger } from "./lib/cloudwatch-logger.js";
import lifiClient from "./lib/lifiClient.js";
import { monitoring } from "./lib/monitoring.js";
import { systemMonitor } from "./lib/systemMonitor.js";
import { generateLiveKitToken } from "./livekit/client.js";
import {
  errorHandler,
  notFoundHandler,
  setupProcessErrorHandlers,
  socketErrorHandler,
} from "./middleware/errorHandler.js";
import { createPerformanceMonitor } from "./middleware/performanceMonitor.js";
import { socketAuthMiddleware } from "./middleware/socketAuth.js";
import adminRouter from "./routes/admin.js";
import adminAuthRouter from "./routes/adminAuth.js";
import aiRouter, { initializeAIRoutes } from "./routes/ai.js";
import authRouter from "./routes/auth.js";
import balancesRouter from "./routes/balances.js";
import cdpWalletRouter from "./routes/cdpWallet.js";
import creditsRouter from "./routes/credits.js";
import cryptoPaymentsRouter from "./routes/cryptoPayment.js";
import feedRouter from "./routes/feed.js";
import ipfsRouter from "./routes/ipfs.js";
import musicGenerationsRouter from "./routes/musicGenerations.js";
import musicLabRouter from "./routes/musicLab.js";
import paymentsRouter from "./routes/payments.js";
import recordingsRouter from "./routes/recordings.js";
import spaRouter from "./routes/spa.js";
import tokensRouter from "./routes/tokens.js";
import trendingTokensRouter from "./routes/trendingTokens.js";
import watermarkRouter from "./routes/watermark.js";
// Phase 4A services
import balanceService from "./services/balanceService.js";
import tokenPurchaseService from "./services/tokenPurchaseService.js";
import { setupBalanceNamespace } from "./sockets/balance.js";
import { setupFeedNamespace } from "./sockets/feed.js";
import { setupMediaNamespace } from "./sockets/media.js";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const app = express();
const server = createServer(app);
const io = new Server(server, {
  cors: {
    origin: true,
    methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    credentials: true,
  },
});

// Sentry middleware (only if Sentry is initialized)
if (monitoring.isEnabled()) {
  // Sentry v9+ uses expressIntegration() which handles request/tracing automatically
  logger.info("Sentry middleware enabled", { component: "middleware" });
}

// Middleware
app.use(
  cors({
    origin: true,
    credentials: true,
  }),
);

// Stripe webhook endpoint needs raw body, so handle it before json parsing
app.use("/api/payments/webhook", express.raw({ type: "application/json" }));

app.use(express.json());
app.use(cookieParser());

// Global CORS headers middleware
app.use((req, res, next) => {
  const origin = req.get('Origin');
  res.header('Access-Control-Allow-Origin', origin || '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS, PATCH');
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization, Cache-Control, Pragma');
  res.header('Access-Control-Allow-Credentials', 'true');
  res.header('Access-Control-Max-Age', '600');
  
  // Handle preflight requests
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }
  
  next();
});

// Performance monitoring (only in production)
if (process.env.NODE_ENV === "production") {
  app.use(
    createPerformanceMonitor({
      slowThreshold: 3000, // Log after 3s
      alertThreshold: 8000, // Alert after 8s
      excludePaths: ["/health", "/favicon.ico", "/api/livekit/token"],
    }),
  );
}

// Health check endpoint
app.get("/health", (req, res) => {
  res.json({ status: "healthy", timestamp: new Date().toISOString() });
});

// LiveKit token endpoint
app.post("/api/livekit/token", async (req, res) => {
  try {
    const { roomName, participantName } = req.body;

    if (!roomName || !participantName) {
      return res
        .status(400)
        .json({ error: "roomName and participantName are required" });
    }

    const token = await generateLiveKitToken(roomName, participantName);
    res.json({ token });
  } catch (error) {
    logger.error("Error generating LiveKit token", {
      error: error.message,
      component: "livekit",
    });
    res.status(500).json({ error: "Failed to generate token" });
  }
});

// Static file serving for uploads (development only)
if (process.env.NODE_ENV !== "production") {
  app.use("/uploads", express.static("uploads"));
}

// API Routes
app.use("/api/auth", authRouter);
app.use("/api/admin/auth", adminAuthRouter);
app.use("/api/admin", adminRouter);
app.use("/api/ai", aiRouter);
app.use("/api/cdp-wallet", cdpWalletRouter);
app.use("/api/feed", feedRouter);
app.use("/api/credits", creditsRouter);
app.use("/api/payments", paymentsRouter);
app.use("/api/crypto-payments", cryptoPaymentsRouter);
app.use("/api/recordings", recordingsRouter);
app.use("/api", watermarkRouter);
app.use("/api/music-generations", musicGenerationsRouter);
app.use("/api/ipfs", ipfsRouter);
app.use("/api/tokens", tokensRouter);
app.use("/api/trending-tokens", trendingTokensRouter);
app.use("/api/balances", balancesRouter);
// Make Socket.IO available to musicLab routes via middleware
app.use(
  "/api/music-lab",
  (req, res, next) => {
    req.io = io;
    next();
  },
  musicLabRouter,
);

// Serve built client assets (Vite build output) BEFORE SPA router
// This ensures JS/CSS files are served with correct MIME types
const clientDistPath = path.join(__dirname, "..", "dist");
app.use(express.static(clientDistPath));

// SSR routes for SPA and dynamic meta tags
// This should come AFTER static file serving to avoid intercepting asset requests
app.use(spaRouter);

// Catch-all route for client-side routing - serve React app for any unmatched routes
// This ensures that routes like /profile, /pitch, etc. work when accessed directly
app.get("*", (req, res, next) => {
  // Skip if this is an asset request (JS, CSS, images, etc.) and let notFoundHandler handle it
  if (
    req.path.match(/\.(js|css|png|jpg|jpeg|gif|svg|ico|woff|woff2|ttf|eot)$/)
  ) {
    return next();
  }

  // Skip if this is an API route and let notFoundHandler handle it
  if (req.path.startsWith("/api/")) {
    return next();
  }

  console.log("Catch-all route hit for:", req.originalUrl);
  res.sendFile(path.join(clientDistPath, "index.html"));
});

// Setup Socket.IO namespaces with authentication
const mediaNamespace = io.of("/media");
const feedNamespace = io.of("/feed");
const balanceNamespace = io.of("/balance");

// Apply authentication middleware to namespaces
mediaNamespace.use(socketAuthMiddleware);
feedNamespace.use(socketAuthMiddleware);
balanceNamespace.use(socketAuthMiddleware);

// Setup namespace handlers
setupMediaNamespace(io);
setupFeedNamespace(io);
setupBalanceNamespace(io);

// Initialize AI routes with WebSocket support
initializeAIRoutes(io);

// 404 handler for unmatched routes
app.use(notFoundHandler);

// Sentry Express error handler (only if Sentry is initialized)
if (monitoring.isEnabled()) {
  Sentry.setupExpressErrorHandler(app);
}

// Custom error handler (must be after Sentry)
app.use(errorHandler);

// Setup process-level error handlers
setupProcessErrorHandlers();

// Optional: automatically run pending migrations before the server starts
try {
  const pending = await migrator.pending();
  if (pending.length > 0) {
    logger.info(`Applying ${pending.length} pending migration(s)`, {
      pendingCount: pending.length,
      component: "database",
    });
    await migrator.up();
    logger.info("Migrations applied successfully", { component: "database" });
  } else {
    logger.info("No pending migrations", { component: "database" });
  }
} catch (migrationError) {
  logger.error("Migration failed. Exiting...", {
    error: migrationError.message,
    component: "database",
  });
  process.exit(1);
}

const PORT = process.env.PORT || 3005;

// Start server
async function startServer() {
  try {
    // Initialize Phase 4A services
    logger.info("Initializing Phase 4A services...", {
      component: "startup",
    });

    await lifiClient.initialize();
    await balanceService.initialize();
    await tokenPurchaseService.initialize();

    logger.info("Phase 4A services initialized successfully", {
      component: "startup",
      services: ["lifiClient", "balanceService", "tokenPurchaseService"],
    });

    server.listen(PORT, () => {
      logger.info(`Pitchroom server running on port ${PORT}`, {
        port: PORT,
        component: "server",
      });
      logger.info("CORS configured to allow all origins (*)", {
        origin: "*",
        component: "server",
      });
      logger.info("WebSocket ready for avatar chat connections", {
        component: "websocket",
      });
      logger.info("Phase 4A: Balance and token purchase services ready", {
        component: "phase4a",
      });

      // Start system monitoring only in production
      if (process.env.NODE_ENV === "production") {
        const monitoringInterval =
          parseInt(process.env.MONITORING_INTERVAL) || 60000; // Default 1 minute

        systemMonitor.startMonitoring((resources) => {
          // Log system info on first run
          if (!systemMonitor._loggedSystemInfo) {
            logger.info("System monitoring started", {
              systemInfo: systemMonitor.getSystemInfo(),
              component: "monitoring",
            });
            systemMonitor._loggedSystemInfo = true;
          }

          // Send resource data to health monitor for alerting
          healthMonitor.trackResourceUsage(resources);

          // Optional: Log high resource usage
          if (
            resources.memory > 80 ||
            resources.cpu > 80 ||
            resources.disk > 85
          ) {
            logger.warn("High resource usage detected", {
              memory: `${resources.memory}%`,
              cpu: `${resources.cpu}%`,
              disk: `${resources.disk}%`,
              component: "systemMonitor",
            });
          }
        }, monitoringInterval);

        logger.info(`System monitoring enabled`, {
          interval: monitoringInterval,
          component: "monitoring",
        });
      } else {
        logger.info("System monitoring disabled (development mode)", {
          component: "monitoring",
        });
      }
    });
  } catch (error) {
    logger.error("Failed to start server", {
      error: error.message,
      component: "startup",
    });
    process.exit(1);
  }
}

// Export app before starting server
export default app;

// Start the server
startServer();

// Graceful shutdown handlers
const gracefulShutdown = (signal) => {
  logger.info(`${signal} received, starting graceful shutdown`, {
    signal,
    component: "shutdown",
  });

  // Close server to stop accepting new connections
  server.close(() => {
    logger.info("HTTP server closed", { component: "shutdown" });

    // Close database connections
    pool.end(() => {
      logger.info("Database connections closed", { component: "shutdown" });
      process.exit(0);
    });
  });

  // Force exit after 10 seconds if graceful shutdown fails
  setTimeout(() => {
    logger.error("Graceful shutdown timeout, forcing exit", {
      component: "shutdown",
    });
    process.exit(1);
  }, 10000);
};

// Handle termination signals
process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));
