# Security

1. The app contains only the Supabase URL and anon key. Provider keys live in Supabase Edge Function secrets and are never returned.
2. Every `muxi` route except `health` needs a signed-in user. It reads and writes the database as that user, so row-level security applies. Only account deletion uses the service role.
3. Live voice uses a single-use Gemini token created by the gateway. Instructions, voice and model are locked inside it.
4. Files are stored under `<user-id>/` in the private `omux-user-files` bucket and opened with links that expire after five minutes.
5. Nothing is added to memory without approval: the model can only create a request, and `resolve_approval` runs it once.
6. Requests are limited per user per minute in the database.
7. Text from the web and files is treated as reference material, and remote images in answers are not loaded.
8. Reading aloud sends the text of that answer to Microsoft's Edge read-aloud service through `muxi-speech`. It is an unofficial service with no guarantee. Choose "This phone's own voice" in Settings to skip it. `muxi-speech` checks the user itself, so deploy it, like `muxi`, with `verify_jwt` off.
