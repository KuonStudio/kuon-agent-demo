import { Container, getContainer } from "@cloudflare/containers";

/**
 * Case by Case demo backend: satu container Node yang sama persis dengan
 * server lokal (src/server.ts via Dockerfile). Semua request demo diarahkan
 * ke satu instance bernama "main" supaya state sesi in-memory tetap konsisten.
 */
export class DemoContainer extends Container {
  defaultPort = 8790;
  sleepAfter = "10m";
}

interface Env {
  DEMO_CONTAINER: DurableObjectNamespace;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const container = getContainer(env.DEMO_CONTAINER, "main");
    return container.fetch(request);
  },
};
