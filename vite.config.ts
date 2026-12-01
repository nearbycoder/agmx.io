import { defineConfig } from "vite"
import { tanstackStart } from "@tanstack/react-start/plugin/vite"
import { nitro } from "nitro/vite"
import viteReact from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"

export default defineConfig({
  resolve: { tsconfigPaths: true },
  server: { port: 3100, strictPort: true },
  optimizeDeps: {
    include: [
      "react", "react-dom", "react-dom/client",
      "sonner", "lucide-react", "clsx", "tailwind-merge",
      "better-auth/react", "better-auth/client/plugins", "@tanstack/react-query"
    ]
  },
  plugins: [
    tailwindcss(),
    tanstackStart({ router: { routeFileIgnorePattern: "\\.(test|spec)\\." } }),
    nitro({ preset: "node-server", plugins: ["./src/server/nitro-plugin.ts"] }),
    viteReact()
  ]
})
