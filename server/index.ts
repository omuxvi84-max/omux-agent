// Local gateway: serves the Edge Function handler from Node, using keys in .env.
// Point the app at it with VITE_GATEWAY_URL=http://localhost:8787/muxi
import 'dotenv/config';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeWebStream } from 'node:stream/web';
import { handler } from '../supabase/functions/muxi/index';

process.env.SUPABASE_URL ??= process.env.VITE_SUPABASE_URL;
process.env.SUPABASE_ANON_KEY ??= process.env.VITE_SUPABASE_ANON_KEY;
const port = Number(process.env.PORT ?? 8787);

createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const response = await handler(new Request(`http://${req.headers.host}${req.url}`, {
    method: req.method,
    headers: Object.entries(req.headers).flatMap(([k, v]) => (typeof v === 'string' ? [[k, v] as [string, string]] : [])),
    body: chunks.length ? Buffer.concat(chunks) : undefined,
  }));
  res.writeHead(response.status, Object.fromEntries(response.headers));
  if (!response.body) return void res.end();
  const body = Readable.fromWeb(response.body as NodeWebStream);
  body.on('error', () => res.end());
  res.on('close', () => body.destroy());
  body.pipe(res);
}).listen(port, '0.0.0.0', () => console.log(`Muxi gateway on http://localhost:${port}/muxi`));
