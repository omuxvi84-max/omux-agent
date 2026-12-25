-- Copy the username chosen at sign-up onto the profile, without blocking welcome or agents if it is taken.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  uname text;
  display text;
begin
  display := coalesce(nullif(new.raw_user_meta_data ->> 'full_name', ''), split_part(coalesce(new.email, ''), '@', 1));
  uname := nullif(lower(regexp_replace(coalesce(new.raw_user_meta_data ->> 'username', ''), '[^a-z0-9_]', '', 'g')), '');
  if uname is not null and char_length(uname) between 3 and 30 then
    begin
      insert into public.profiles (user_id, display_name, username)
      values (new.id, display, uname)
      on conflict do nothing;
    exception when unique_violation then
      insert into public.profiles (user_id, display_name)
      values (new.id, display)
      on conflict do nothing;
    end;
  else
    insert into public.profiles (user_id, display_name)
    values (new.id, display)
    on conflict do nothing;
  end if;
  perform public.seed_default_agents(new.id);
  perform public.notify_user(
    new.id,
    'welcome',
    'Welcome to Muxi',
    'Your personal AI assistant is ready. Start a chat, or open Settings to make Muxi yours.',
    '{}'::jsonb
  );
  return new;
end $$;
