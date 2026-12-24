// The parts of Deno the functions use, so `npm run typecheck` covers them too.
declare namespace Deno {
  interface TlsConn { read(p: Uint8Array): Promise<number | null>; write(p: Uint8Array): Promise<number>; close(): void }
  function connectTls(options: { hostname: string; port: number }): Promise<TlsConn>;
  function serve(handler: (req: Request) => Response | Promise<Response>): void;
  const env: { get(name: string): string | undefined };
}
declare module 'npm:msedge-tts@2.1.1' {
  export const MsEdgeTTS: unknown;
  export const OUTPUT_FORMAT: { AUDIO_24KHZ_48KBITRATE_MONO_MP3: string };
}
