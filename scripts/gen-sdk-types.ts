import { execSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { buildOpenApiSpec } from "../src/shared/api/Api"

const sdk = join(import.meta.dirname, "..", "packages", "sdk")
writeFileSync(join(sdk, "openapi.json"), JSON.stringify(buildOpenApiSpec(), null, 2) + "\n")
console.log("✓ wrote packages/sdk/openapi.json")
if (!process.argv.includes("--spec-only")) {
  execSync("npm run gen", { cwd: sdk, stdio: "inherit" })
}
