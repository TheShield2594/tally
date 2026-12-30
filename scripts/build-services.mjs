// Rebuilds the service picker: public/js/services.js and the logos in public/services/.
//
//   npm pack simple-icons && tar xzf simple-icons-*.tgz
//   node scripts/build-services.mjs ./package
//
// Logos come from Simple Icons (CC0). Some companies ask not to be included there; those
// services are listed without a logo, and Tally shows their first letter instead.
import fs from 'node:fs';
import path from 'node:path';

const E = 'Entertainment', M = 'Music', S = 'Software', C = 'Cloud & storage', N = 'News & reading', H = 'Health & fitness', U = 'Utilities', O = 'Other';

// [name, website, category, Simple Icons slug or a color for services without a logo, other names people type]
const SERVICES = [
  // Most common first: these are what the picker offers before anything is typed.
  ['Netflix', 'netflix.com', E, 'netflix'],
  ['Spotify', 'spotify.com', M, 'spotify'],
  ['YouTube Premium', 'youtube.com/premium', E, 'youtube'],
  ['Amazon Prime', 'amazon.com/prime', O, 'blue', 'prime video'],
  ['Disney+', 'disneyplus.com', E, 'blue', 'disney plus'],
  ['iCloud+', 'icloud.com', C, 'icloud', 'apple storage'],
  ['ChatGPT', 'chatgpt.com', S, 'mint', 'openai'],
  ['Microsoft 365', 'microsoft365.com', S, 'peach', 'office 365'],
  // Video
  ['Apple TV', 'tv.apple.com', E, 'appletv', 'apple tv+'],
  ['Crunchyroll', 'crunchyroll.com', E, 'crunchyroll', 'anime'],
  ['DAZN', 'dazn.com', E, 'dazn', 'sports'],
  ['Fubo', 'fubo.tv', E, 'fubo', 'sports'],
  ['HBO Max', 'hbomax.com', E, 'hbomax'],
  ['Hulu', 'hulu.com', E, 'mint'],
  ['MUBI', 'mubi.com', E, 'mubi'],
  ['Nebula', 'nebula.tv', E, 'nebula'],
  ['Paramount+', 'paramountplus.com', E, 'paramountplus', 'paramount plus'],
  ['Peacock', 'peacocktv.com', E, 'peach'],
  ['Plex Pass', 'plex.tv', E, 'plex'],
  ['Emby Premiere', 'emby.media', E, 'emby'],
  ['Starz', 'starz.com', E, 'starz'],
  ['Twitch', 'twitch.tv', E, 'twitch'],
  ['Kick', 'kick.com', E, 'kick'],
  ['Vimeo', 'vimeo.com', E, 'vimeo'],
  ['YouTube TV', 'tv.youtube.com', E, 'youtubetv'],
  ['Letterboxd', 'letterboxd.com', E, 'letterboxd'],
  ['Trakt', 'trakt.tv', E, 'trakt'],
  ['MLB.TV', 'mlb.com', E, 'mlb', 'baseball'],
  ['NBA League Pass', 'nba.com', E, 'nba', 'basketball'],
  // Music and audio
  ['Apple Music', 'music.apple.com', M, 'applemusic'],
  ['Audible', 'audible.com', N, 'audible', 'audiobooks'],
  ['Deezer', 'deezer.com', M, 'deezer'],
  ['Pandora', 'pandora.com', M, 'pandora'],
  ['Pocket Casts', 'pocketcasts.com', M, 'pocketcasts', 'podcasts'],
  ['SoundCloud', 'soundcloud.com', M, 'soundcloud'],
  ['Tidal', 'tidal.com', M, 'tidal'],
  ['YouTube Music', 'music.youtube.com', M, 'youtubemusic'],
  // Games
  ['Apple Arcade', 'apple.com/apple-arcade', E, 'applearcade', 'games'],
  ['EA Play', 'ea.com/ea-play', E, 'ea', 'games'],
  ['Humble Choice', 'humblebundle.com', E, 'humblebundle', 'humble bundle games'],
  ['Nintendo Switch Online', 'nintendo.com', E, 'rose', 'games'],
  ['PlayStation Plus', 'playstation.com', E, 'playstation', 'ps plus games'],
  ['Roblox', 'roblox.com', E, 'roblox', 'games'],
  ['Ubisoft+', 'ubisoft.com', E, 'ubisoft', 'games'],
  ['Xbox Game Pass', 'xbox.com', E, 'mint', 'games'],
  ['Chess.com', 'chess.com', E, 'chessdotcom'],
  // AI and work
  ['1Password', '1password.com', S, '1password', 'password manager'],
  ['Adobe Creative Cloud', 'adobe.com', S, 'rose', 'photoshop lightroom'],
  ['AdGuard', 'adguard.com', S, 'adguard'],
  ['Airtable', 'airtable.com', S, 'airtable'],
  ['Asana', 'asana.com', S, 'asana'],
  ['Bitwarden', 'bitwarden.com', S, 'bitwarden', 'password manager'],
  ['Canva', 'canva.com', S, 'lavender'],
  ['Claude', 'claude.ai', S, 'claude', 'anthropic'],
  ['Cursor', 'cursor.com', S, 'cursor'],
  ['Dashlane', 'dashlane.com', S, 'dashlane', 'password manager'],
  ['DeepL', 'deepl.com', S, 'deepl', 'translate'],
  ['Discord Nitro', 'discord.com', E, 'discord'],
  ['ElevenLabs', 'elevenlabs.io', S, 'elevenlabs'],
  ['Evernote', 'evernote.com', S, 'evernote'],
  ['Figma', 'figma.com', S, 'figma'],
  ['GitHub', 'github.com', S, 'github'],
  ['GitHub Copilot', 'github.com/features/copilot', S, 'githubcopilot'],
  ['GitLab', 'gitlab.com', S, 'gitlab'],
  ['Google AI Pro', 'gemini.google.com', S, 'googlegemini', 'gemini'],
  ['Grammarly', 'grammarly.com', S, 'grammarly'],
  ['IFTTT', 'ifttt.com', S, 'ifttt'],
  ['JetBrains', 'jetbrains.com', S, 'jetbrains', 'intellij'],
  ['LastPass', 'lastpass.com', S, 'lastpass', 'password manager'],
  ['Linear', 'linear.app', S, 'linear'],
  ['LinkedIn Premium', 'linkedin.com', O, 'blue'],
  ['Mailchimp', 'mailchimp.com', S, 'mailchimp'],
  ['Midjourney', 'midjourney.com', S, 'gray'],
  ['Notion', 'notion.com', S, 'notion'],
  ['Obsidian', 'obsidian.md', S, 'obsidian'],
  ['Perplexity', 'perplexity.ai', S, 'perplexity'],
  ['QuickBooks', 'quickbooks.intuit.com', S, 'quickbooks', 'accounting'],
  ['Raycast', 'raycast.com', S, 'raycast'],
  ['Replit', 'replit.com', S, 'replit'],
  ['Setapp', 'setapp.com', S, 'setapp'],
  ['Sketch', 'sketch.com', S, 'sketch'],
  ['Slack', 'slack.com', S, 'lavender'],
  ['Suno', 'suno.com', S, 'suno'],
  ['Telegram Premium', 'telegram.org', S, 'telegram'],
  ['Todoist', 'todoist.com', S, 'todoist'],
  ['Trello', 'trello.com', S, 'trello'],
  ['X Premium', 'x.com', O, 'x', 'twitter'],
  ['Xero', 'xero.com', S, 'xero', 'accounting'],
  ['YNAB', 'ynab.com', S, 'blue', 'you need a budget'],
  ['Zapier', 'zapier.com', S, 'zapier'],
  ['Zoho', 'zoho.com', S, 'zoho'],
  ['Zoom', 'zoom.us', S, 'zoom'],
  // Privacy and email
  ['ExpressVPN', 'expressvpn.com', S, 'expressvpn'],
  ['Fastmail', 'fastmail.com', S, 'blue', 'email'],
  ['HEY', 'hey.com', S, 'hey', 'email'],
  ['Mullvad VPN', 'mullvad.net', S, 'mullvad'],
  ['NextDNS', 'nextdns.io', S, 'nextdns'],
  ['NordVPN', 'nordvpn.com', S, 'nordvpn'],
  ['Private Internet Access', 'privateinternetaccess.com', S, 'privateinternetaccess', 'pia vpn'],
  ['Proton', 'proton.me', S, 'proton', 'email'],
  ['Proton Mail', 'proton.me/mail', S, 'protonmail', 'email'],
  ['Proton VPN', 'protonvpn.com', S, 'protonvpn'],
  ['SimpleLogin', 'simplelogin.io', S, 'simplelogin', 'email'],
  ['Surfshark', 'surfshark.com', S, 'surfshark', 'vpn'],
  ['Tailscale', 'tailscale.com', S, 'tailscale', 'vpn'],
  ['Tuta', 'tuta.com', S, 'tuta', 'email tutanota'],
  // Storage, hosting and domains
  ['Backblaze', 'backblaze.com', C, 'backblaze', 'backup'],
  ['Box', 'box.com', C, 'box'],
  ['Cloudflare', 'cloudflare.com', C, 'cloudflare', 'domain'],
  ['DigitalOcean', 'digitalocean.com', C, 'digitalocean', 'hosting vps'],
  ['Dropbox', 'dropbox.com', C, 'dropbox'],
  ['Gandi', 'gandi.net', C, 'gandi', 'domain'],
  ['Ghost', 'ghost.org', C, 'ghost', 'blog'],
  ['GoDaddy', 'godaddy.com', C, 'godaddy', 'domain'],
  ['Google One', 'one.google.com', C, 'google', 'google drive storage'],
  ['Hetzner', 'hetzner.com', C, 'hetzner', 'hosting vps'],
  ['Hostinger', 'hostinger.com', C, 'hostinger', 'hosting'],
  ['IONOS', 'ionos.com', C, 'ionos', 'hosting'],
  ['MEGA', 'mega.io', C, 'mega'],
  ['Namecheap', 'namecheap.com', C, 'namecheap', 'domain'],
  ['Netlify', 'netlify.com', C, 'netlify', 'hosting'],
  ['OneDrive', 'onedrive.com', C, 'blue', 'microsoft storage'],
  ['OVHcloud', 'ovhcloud.com', C, 'ovh', 'hosting'],
  ['pCloud', 'pcloud.com', C, 'mint'],
  ['Porkbun', 'porkbun.com', C, 'porkbun', 'domain'],
  ['Railway', 'railway.com', C, 'railway', 'hosting'],
  ['Render', 'render.com', C, 'render', 'hosting'],
  ['Shopify', 'shopify.com', S, 'shopify', 'store'],
  ['Squarespace', 'squarespace.com', C, 'squarespace', 'website'],
  ['Supabase', 'supabase.com', C, 'supabase'],
  ['Vercel', 'vercel.com', C, 'vercel', 'hosting'],
  ['Vultr', 'vultr.com', C, 'vultr', 'hosting vps'],
  ['Wix', 'wix.com', C, 'wix', 'website'],
  ['WordPress.com', 'wordpress.com', C, 'wordpress', 'blog website'],
  // News, reading and creators
  ['Apple News+', 'apple.com/apple-news', N, 'applenews'],
  ['Feedly', 'feedly.com', N, 'feedly', 'rss'],
  ['Inoreader', 'inoreader.com', N, 'inoreader', 'rss'],
  ['Instapaper', 'instapaper.com', N, 'instapaper'],
  ['Kindle Unlimited', 'amazon.com/kindle-unlimited', N, 'peach', 'books'],
  ['Medium', 'medium.com', N, 'medium'],
  ['Patreon', 'patreon.com', E, 'patreon'],
  ['Substack', 'substack.com', N, 'substack', 'newsletter'],
  ['The Guardian', 'theguardian.com', N, 'theguardian', 'newspaper'],
  ['The New York Times', 'nytimes.com', N, 'newyorktimes', 'nyt newspaper'],
  ['The Washington Post', 'washingtonpost.com', N, 'gray', 'newspaper'],
  // Learning
  ['Babbel', 'babbel.com', O, 'peach', 'language'],
  ['Coursera', 'coursera.org', O, 'coursera', 'courses'],
  ['Duolingo', 'duolingo.com', O, 'duolingo', 'language'],
  ['Skillshare', 'skillshare.com', O, 'skillshare', 'courses'],
  ['Udemy', 'udemy.com', O, 'udemy', 'courses'],
  // Health, dating and home
  ['AllTrails', 'alltrails.com', H, 'alltrails', 'hiking'],
  ['Fitbit Premium', 'fitbit.com', H, 'fitbit'],
  ['Garmin Connect+', 'garmin.com', H, 'garmin'],
  ['Headspace', 'headspace.com', H, 'headspace', 'meditation'],
  ['Komoot', 'komoot.com', H, 'komoot', 'hiking cycling'],
  ['MyFitnessPal', 'myfitnesspal.com', H, 'blue'],
  ['Peloton', 'onepeloton.com', H, 'peloton'],
  ['Strava', 'strava.com', H, 'strava', 'running cycling'],
  ['WHOOP', 'whoop.com', H, 'gray'],
  ['Bumble', 'bumble.com', O, 'peach', 'dating'],
  ['Tinder', 'tinder.com', O, 'tinder', 'dating'],
  ['Costco', 'costco.com', O, 'rose', 'membership'],
  ['DashPass', 'doordash.com', O, 'doordash', 'doordash delivery'],
  ['Deliveroo Plus', 'deliveroo.co.uk', O, 'deliveroo', 'delivery'],
  ['HelloFresh', 'hellofresh.com', O, 'hellofresh', 'meal kit'],
  ['Instacart+', 'instacart.com', O, 'instacart', 'groceries delivery'],
  ['Lyft Pink', 'lyft.com', O, 'lyft'],
  ['Uber One', 'uber.com', O, 'uber', 'delivery'],
  ['Walmart+', 'walmart.com', O, 'blue', 'delivery'],
  ['Ring', 'ring.com', U, 'ring', 'security camera'],
  // Phone and internet
  ['AT&T', 'att.com', U, 'atandt', 'phone internet'],
  ['Google Fi', 'fi.google.com', U, 'mint', 'phone'],
  ['O2', 'o2.co.uk', U, 'o2', 'phone'],
  ['Orange', 'orange.com', U, 'orange', 'phone internet'],
  ['Sky', 'sky.com', U, 'sky', 'tv internet'],
  ['Starlink', 'starlink.com', U, 'gray', 'internet'],
  ['T-Mobile', 't-mobile.com', U, 'rose', 'phone'],
  ['Telekom', 'telekom.de', U, 'deutschetelekom', 'phone internet'],
  ['Verizon', 'verizon.com', U, 'verizon', 'phone internet'],
  ['Virgin Media', 'virginmedia.com', U, 'virginmedia', 'internet'],
  ['Vodafone', 'vodafone.com', U, 'vodafone', 'phone'],
];

// Where to cancel, on the provider's own site: the page that does it, or their article on how.
// Open a link and see that it's the right page before listing it; a wrong one is worse than none.
const CANCEL_PAGES = {
  'Netflix': 'https://www.netflix.com/cancelplan',
  'Spotify': 'https://www.spotify.com/account/subscription/manage/',
  'YouTube Premium': 'https://www.youtube.com/paid_memberships',
  'Disney+': 'https://help.disneyplus.com/article/disneyplus-cancel',
  'iCloud+': 'https://support.apple.com/108318',
  'ChatGPT': 'https://help.openai.com/en/articles/7232927-canceling-your-chatgpt-subscription',
  'Microsoft 365': 'https://support.microsoft.com/en-us/accounts-billing/subscriptions/cancel-a-microsoft-365-subscription',
  'Apple TV': 'https://support.apple.com/118398',
  'Apple Music': 'https://support.apple.com/118399',
  'HBO Max': 'https://hbomax.com/subscription',
  'Hulu': 'https://www.hulu.com/account',
  'Peacock': 'https://www.peacocktv.com/account/plans',
  'Audible': 'https://www.audible.com/help/article/cancel-membership',
  'PlayStation Plus': 'https://www.playstation.com/en-us/support/store/cancel-ps-store-subscription/',
  'Nintendo Switch Online': 'https://en-americas-support.nintendo.com/app/answers/detail/a_id/41196',
  '1Password': 'https://support.1password.com/manage-subscription/',
  'Adobe Creative Cloud': 'https://helpx.adobe.com/account/individual/subscriptions-and-plans/renewals-and-cancellations/cancel-adobe-subscription.html',
  'Claude': 'https://support.claude.com/en/articles/8325617-cancel-your-pro-max-or-ultra-subscription',
  'Dropbox': 'https://help.dropbox.com/plans/downgrade-dropbox-individual-plans',
  'Google One': 'https://support.google.com/googleone/answer/9056360',
  'Notion': 'https://www.notion.com/help/upgrade-or-downgrade-your-plan',
  'LinkedIn Premium': 'https://www.linkedin.com/help/linkedin/answer/a545578',
  'NordVPN': 'https://support.nordvpn.com/hc/en-us/articles/19556844985489-How-to-cancel-auto-renewal-for-your-NordVPN-subscription',
  'The New York Times': 'https://www.nytimes.com/account/cancel',
  'Strava': 'https://www.strava.com/account',
  'HelloFresh': 'https://www.hellofresh.com/about/how-to-cancel-hellofresh-subscription',
  'DashPass': 'https://help.doordash.com/en-us/consumers/article/how-do-i-cancel-my-dashpass-subscription',
  'GitHub': 'https://docs.github.com/en/billing/how-tos/manage-plan-and-licenses/downgrade-plan',
  'Grammarly': 'https://account.grammarly.com/subscription',
};

const COLORS = ['blue', 'lavender', 'mint', 'gray', 'peach', 'rose'];
const pkg = process.argv[2];
if (!pkg) throw new Error('Pass the folder of an unpacked simple-icons package');
const root = path.join(import.meta.dirname, '..', 'public');
const icons = new Map(JSON.parse(fs.readFileSync(path.join(pkg, 'data/simple-icons.json'), 'utf8')).filter((i) => i.slug).map((i) => [i.slug, i]));
const { version } = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8'));

const rgb = (hex) => [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
function luminance(hex) {
  const [r, g, b] = rgb(hex).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** The app color closest in hue to a brand color. */
function tint(hex) {
  const [r, g, b] = rgb(hex);
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (d < 0.12) return 'gray';
  const hue = 60 * (max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4);
  if (hue < 15 || hue >= 315) return 'rose';
  if (hue < 70) return 'peach';
  if (hue < 180) return 'mint';
  if (hue < 240) return 'blue';
  return 'lavender';
}

const out = path.join(root, 'services');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out);
const seen = new Set();
const rows = SERVICES.map(([name, site, category, iconOrColor, also = '']) => {
  const id = name.toLowerCase().replace(/\+/g, '-plus').replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (seen.has(id)) throw new Error(`${name} is listed twice`);
  seen.add(id);
  let color = iconOrColor;
  const hasLogo = !COLORS.includes(iconOrColor);
  if (hasLogo) {
    const icon = icons.get(iconOrColor);
    if (!icon) throw new Error(`Simple Icons ${version} has no "${iconOrColor}" (${name}). Give it a color instead.`);
    const d = /<path d="([^"]+)"/.exec(fs.readFileSync(path.join(pkg, 'icons', `${iconOrColor}.svg`), 'utf8'))[1];
    const ink = luminance(icon.hex) > 0.4 ? '#111' : '#fff';
    // The mark sits in the middle of a tile in the brand's color.
    fs.writeFileSync(path.join(out, `${id}.svg`), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-9 -9 42 42"><path fill="#${icon.hex}" d="M-9-9h42v42H-9z"/><path fill="${ink}" d="${d}"/></svg>\n`);
    color = tint(icon.hex);
  }
  const cancel = CANCEL_PAGES[name];
  return `  ${JSON.stringify([id, name, `https://${site}`, category, color, hasLogo ? 1 : 0, also, ...(cancel ? [cancel] : [])])},`;
});
for (const name of Object.keys(CANCEL_PAGES)) if (!SERVICES.some(([n]) => n === name)) throw new Error(`Cancellation page for ${name}, which isn't in the list`);

fs.writeFileSync(path.join(root, 'js/services.js'), `// Made by scripts/build-services.mjs from Simple Icons ${version}. Edit the list there, not here.
// Used by the browser (the picker) and the server (checking ids, matching imports).

export const SERVICES = [
${rows.join('\n')}
].map(([id, name, url, category, color, logo, also, cancelUrl = null]) => ({ id, name, url, category, color, logo: !!logo, also, cancelUrl }));

const byId = new Map(SERVICES.map((s) => [s.id, s]));
export const getService = (id) => byId.get(id) || null;

// "Disney+", "disney plus" and "Disney Plus" are the same thing.
const norm = (s) => String(s ?? '').normalize('NFKD').toLowerCase().replace(/\\+/g, ' plus').replace(/[^\\p{L}\\p{N}]+/gu, ' ').trim();
const byName = new Map(SERVICES.map((s) => [norm(s.name), s]));

/** The service with exactly this name, ignoring case and punctuation. */
export const matchService = (name) => byName.get(norm(name)) || null;

/** Services for what's been typed: names that start with it, then words that do, then other names for it. */
export function searchServices(query, limit = 8) {
  const q = norm(query);
  if (!q) return SERVICES.slice(0, limit);
  const rank = (s) => {
    const name = norm(s.name);
    if (name.startsWith(q)) return 0;
    if (\` \${name}\`.includes(\` \${q}\`)) return 1;
    if (name.replaceAll(' ', '').startsWith(q.replaceAll(' ', ''))) return 2;
    return \` \${norm(s.also)}\`.includes(\` \${q}\`) ? 3 : -1;
  };
  return SERVICES.map((s) => [rank(s), s]).filter(([r]) => r >= 0).sort((a, b) => a[0] - b[0]).slice(0, limit).map(([, s]) => s);
}
`);
console.log(`${rows.length} services, ${fs.readdirSync(out).length} logos`);
