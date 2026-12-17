-- Final review m13: helper is only used inside definer RPCs; keep it off the public API like the others.
revoke execute on function current_practice_day(uuid) from public, anon, authenticated;
