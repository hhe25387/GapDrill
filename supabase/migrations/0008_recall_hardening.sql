-- Checkpoint A minors: idempotency keys are mandatory and must match the replayed answer; helpers off the public API.

create or replace function gre_replay_checked(a gre_attempts, p_word_id int, p_kind text) returns jsonb
language plpgsql immutable as $$
begin
  if a.word_id <> p_word_id or a.kind <> p_kind then
    raise exception 'attempt id reused for a different answer' using errcode = '22023';
  end if;
  return gre_replay(a);
end $$;

-- Wrap the RPCs: reject a missing attempt id, and replay only a matching answer.
alter function gre_learn(int, uuid, uuid) rename to gre_learn_inner;
alter function gre_rate(int, text, int, uuid, uuid, int, int) rename to gre_rate_inner;

create function gre_learn(p_word_id int, p_client_attempt_id uuid, p_group_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare prior gre_attempts;
begin
  if p_client_attempt_id is null then raise exception 'attempt id required' using errcode = '22023'; end if;
  select * into prior from gre_attempts where client_attempt_id = p_client_attempt_id and user_id = auth.uid();
  if found then return gre_replay_checked(prior, p_word_id, 'learn'); end if;
  return gre_learn_inner(p_word_id, p_client_attempt_id, p_group_id);
end $$;

create function gre_rate(p_word_id int, p_kind text, p_grade int, p_client_attempt_id uuid, p_group_id uuid,
                         p_reveal_ms int, p_rate_ms int) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare prior gre_attempts;
begin
  if p_client_attempt_id is null then raise exception 'attempt id required' using errcode = '22023'; end if;
  select * into prior from gre_attempts where client_attempt_id = p_client_attempt_id and user_id = auth.uid();
  if found then return gre_replay_checked(prior, p_word_id, p_kind); end if;
  return gre_rate_inner(p_word_id, p_kind, p_grade, p_client_attempt_id, p_group_id, p_reveal_ms, p_rate_ms);
end $$;

revoke execute on function gre_learn_inner(int, uuid, uuid), gre_rate_inner(int, text, int, uuid, uuid, int, int),
  gre_word_card(gre_words), gre_why(int, int), gre_replay(gre_attempts), gre_replay_checked(gre_attempts, int, text)
  from public, anon, authenticated;
revoke execute on function gre_learn(int, uuid, uuid), gre_rate(int, text, int, uuid, uuid, int, int) from public, anon;
grant execute on function gre_learn(int, uuid, uuid), gre_rate(int, text, int, uuid, uuid, int, int) to authenticated;
