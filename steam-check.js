const FIRST_INDIVIDUAL_ID = 76561197960265729n;
const LAST_INDIVIDUAL_ID = 76561202255233023n;
const RUST_APP_ID = 252490;

function isIndividualSteamId(value) {
  return typeof value === 'string' && /^\d{17}$/.test(value) &&
    BigInt(value) >= FIRST_INDIVIDUAL_ID && BigInt(value) <= LAST_INDIVIDUAL_ID;
}

export function parseSteamInput(input) {
  const value = input.trim();
  if (isIndividualSteamId(value)) return { id: value };
  const path = value.match(/^(?:https?:\/\/)?steamcommunity\.com\/(profiles|id)\/([a-z0-9_-]+)\/?(?:[?#][^\s]*)?$/i);
  if (!path) return null;
  if (path[1].toLowerCase() === 'profiles') return isIndividualSteamId(path[2]) ? { id: path[2] } : null;
  return { alias: path[2] };
}

async function steamRequest(path, query, key, fetchFn) {
  const url = new URL(path, 'https://api.steampowered.com/');
  url.search = new URLSearchParams({ key, ...query });
  try {
    const response = await fetchFn(url, { signal: AbortSignal.timeout(4500), redirect: 'error' });
    if (response.ok) return await response.json();
  } catch {
    // Network failure is distinct from Steam confirming that a profile does not exist.
  }
  return null;
}

export async function checkSteamAccount(parsed, key, fetchFn = fetch, { full = true } = {}) {
  let id = parsed.id;
  if (!key) return { status: 'unconfigured', id };
  if (parsed.alias) {
    const vanity = await steamRequest('ISteamUser/ResolveVanityURL/v1/', { vanityurl: parsed.alias }, key, fetchFn);
    if (vanity?.response?.success === 42) return { status: 'not_found' };
    id = vanity?.response?.steamid;
    if (vanity?.response?.success !== 1 || !isIndividualSteamId(id)) return { status: 'unavailable' };
  }

  const data = await steamRequest('ISteamUser/GetPlayerSummaries/v2/', { steamids: id }, key, fetchFn);
  const players = data?.response?.players;
  if (!Array.isArray(players)) return { status: 'unavailable', id };
  const player = players.find((candidate) => candidate?.steamid === id);
  if (!player) return { status: 'not_found' };
  const result = { status: 'found', id, visibility: player.communityvisibilitystate, createdAt: player.timecreated };
  if (!full) return result;

  const [bansData, gamesData] = await Promise.all([
    steamRequest('ISteamUser/GetPlayerBans/v1/', { steamids: id }, key, fetchFn),
    steamRequest('IPlayerService/GetOwnedGames/v1/', {
      input_json: JSON.stringify({ steamid: id, appids_filter: [RUST_APP_ID] }),
    }, key, fetchFn),
  ]);
  const bans = Array.isArray(bansData?.players) ? bansData.players.find((record) => record?.SteamId === id) : null;
  const games = gamesData?.response?.games;
  const rust = Array.isArray(games) ? games.find((game) => game?.appid === RUST_APP_ID) : null;
  return { ...result, bans, rustMinutes: rust?.playtime_forever };
}

export function steamCheckError(result) {
  if (result.status === 'not_found') return 'Steam не нашёл этот профиль. Проверьте ID или ссылку и заполните форму ещё раз.';
  if (!result.id) return 'Сейчас не удалось проверить короткую ссылку Steam. Укажите SteamID64 или ссылку вида steamcommunity.com/profiles/…';
  return null;
}

export function describeSteamCheck(result, reportedHours) {
  const url = `https://steamcommunity.com/profiles/${result.id}/`;
  const lines = ['### Автопроверка Steam', `Профиль: <${url}>`];
  if (result.status !== 'found') {
    lines.push(result.status === 'unconfigured' ? 'Проверка отключена. Нужен ключ Steam Web API.' : 'Steam API недоступен. Профиль требует ручной проверки.');
  } else {
    lines.push(result.visibility === 3 ? 'Видимость: открытый профиль.' : 'Видимость: профиль ограничен или закрыт.');
    if (Number.isSafeInteger(result.createdAt) && result.createdAt > 0) lines.push(`Дата создания: <t:${result.createdAt}:D>`);
    const { bans, rustMinutes } = result;
    if (bans && Number.isSafeInteger(bans.NumberOfVACBans) && Number.isSafeInteger(bans.NumberOfGameBans)) {
      lines.push(`VAC: ${bans.NumberOfVACBans} · Игровые блокировки: ${bans.NumberOfGameBans} · Блокировка сообщества: ${bans.CommunityBanned ? 'да' : 'нет'}.`);
    } else {
      lines.push('Сведения о блокировках недоступны.');
    }
    if (Number.isSafeInteger(rustMinutes) && rustMinutes >= 0) {
      const hours = Math.round(rustMinutes / 60);
      lines.push(`Часы в Rust по данным Steam: ${hours} ч.`);
      if (reportedHours != null && Number(reportedHours) !== hours) lines.push('Часы из анкеты отличаются от данных Steam.');
    } else {
      lines.push('Часы в Rust недоступны через Steam.');
    }
  }
  return lines.join('\n');
}
