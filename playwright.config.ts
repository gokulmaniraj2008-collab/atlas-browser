import { defineConfig } from "@playwright/test";
export default defineConfig({
 testDir:"./tests/mobile",testMatch:"**/*.spec.ts",fullyParallel:false,workers:2,timeout:45000,
 expect:{timeout:8000},reporter:[["list"],["./tests/mobile/report-reporter.ts"]],
 outputDir:"test-results/playwright",
 use:{browserName:"chromium",headless:true,actionTimeout:10000,navigationTimeout:20000,screenshot:"only-on-failure",trace:"retain-on-failure",launchOptions:{executablePath:process.env.CHROMIUM_PATH??"/usr/bin/chromium",args:["--no-sandbox","--disable-dev-shm-usage"]}},
 webServer:{command:"npx tsx tests/mobile/server.ts",url:"http://127.0.0.1:4173",reuseExistingServer:!process.env.CI,timeout:15000}
});
