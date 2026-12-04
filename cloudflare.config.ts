import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "dutchdate",
    entrypoint: "./src/worker.js",
    compatibilityDate: "2026-12-04",
    compatibilityFlags: ["nodejs_compat"],
    observability: {
      enabled: true,
      logs: {
        enabled: true,
        head_sampling_rate: 1
      },
      traces: {
        enabled: true,
        head_sampling_rate: 0.01
      }
    },
    assets: {
      directory: "./public"
    },
    env: {
      ASSETS: bindings.assets(),
      DB: bindings.d1({
        name: "dutchdate-db",
        id: "7024548e-2dc3-472a-b228-47408d39bd8c"
      })
    }
  }
});
