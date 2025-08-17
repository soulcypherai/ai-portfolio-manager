// One-time script to generate CDP wallets for all existing users
import dotenv from "dotenv";

import pool from "../db/index.js";
import cdpWalletService from "../services/cdpWalletService.js";

dotenv.config();

async function generateCdpWalletsForExistingUsers() {
  console.log("🚀 Starting CDP wallet generation for existing users...");
  console.log("=".repeat(60));

  try {
    // Validate environment
    cdpWalletService.validateEnvironment();

    // Get all users who don't have a CDP wallet yet
    const usersResult = await pool.query(
      'SELECT id, handle, wallet_address, email FROM "User" WHERE cdp_wallet_address IS NULL ORDER BY created_at ASC',
    );

    const users = usersResult.rows;
    console.log(`📊 Found ${users.length} users without CDP wallets`);

    if (users.length === 0) {
      console.log("✅ All users already have CDP wallets!");
      return;
    }

    let successCount = 0;
    let errorCount = 0;

    // Process users in batches to avoid overwhelming the CDP service
    const batchSize = 5;

    for (let i = 0; i < users.length; i += batchSize) {
      const batch = users.slice(i, i + batchSize);
      console.log(
        `\n🔄 Processing batch ${Math.floor(i / batchSize) + 1}/${Math.ceil(users.length / batchSize)}`,
      );

      // Process batch concurrently
      const batchPromises = batch.map(async (user) => {
        try {
          console.log(
            `  🔄 Creating CDP wallet for user: ${user.id} (${user.handle || user.email || "Anonymous"})`,
          );

          // Create CDP wallet
          const walletResult = await cdpWalletService.createWalletForUser(
            user.id,
          );

          // Update user record
          await cdpWalletService.updateUserWithCdpWallet(
            user.id,
            walletResult.cdpAddress,
          );

          console.log(`  ✅ Success: ${user.id} -> ${walletResult.cdpAddress}`);
          return {
            success: true,
            userId: user.id,
            address: walletResult.cdpAddress,
          };
        } catch (error) {
          console.error(`  ❌ Error for user ${user.id}:`, error.message);
          return { success: false, userId: user.id, error: error.message };
        }
      });

      const batchResults = await Promise.allSettled(batchPromises);

      // Count results
      batchResults.forEach((result) => {
        if (result.status === "fulfilled") {
          if (result.value.success) {
            successCount++;
          } else {
            errorCount++;
          }
        } else {
          errorCount++;
        }
      });

      // Small delay between batches to be respectful to the API
      if (i + batchSize < users.length) {
        console.log("  ⏳ Waiting 2 seconds before next batch...");
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }

    console.log("\n" + "=".repeat(60));
    console.log("📊 CDP Wallet Generation Summary:");
    console.log(`✅ Successfully created: ${successCount} wallets`);
    console.log(`❌ Failed: ${errorCount} wallets`);
    console.log(
      `📈 Success rate: ${((successCount / users.length) * 100).toFixed(1)}%`,
    );

    // Show some example wallets created
    if (successCount > 0) {
      console.log("\n📍 Sample wallets created:");
      const sampleResult = await pool.query(
        'SELECT id, handle, cdp_wallet_address FROM "User" WHERE cdp_wallet_address IS NOT NULL LIMIT 3',
      );

      sampleResult.rows.forEach((user) => {
        console.log(
          `  ${user.handle || "Anonymous"} (${user.id}): ${user.cdp_wallet_address}`,
        );
      });
    }

    console.log("\n🎉 CDP wallet generation completed!");
  } catch (error) {
    console.error("💥 Script failed:", error.message);
    process.exit(1);
  } finally {
    await pool.end();
  }
}

// Run the script if executed directly
if (import.meta.url === `file://${process.argv[1]}`) {
  generateCdpWalletsForExistingUsers()
    .then(() => {
      console.log("✅ Script execution completed");
      process.exit(0);
    })
    .catch((error) => {
      console.error("💥 Script execution failed:", error);
      process.exit(1);
    });
}

export { generateCdpWalletsForExistingUsers };
