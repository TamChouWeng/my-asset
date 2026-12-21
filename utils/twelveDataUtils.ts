export interface PriceLookup {
    ticker: string;
    exchange?: string;
}

import { fetchLiveStockPrice, yahooProxy } from './yahooFinanceUtils';

// ponytail: static mapping for popular Bursa Malaysia tickers to Yahoo 4-digit codes (.KL)
const KLSE_TICKER_MAP: Record<string, string> = {
    'MAYBANK': '1155.KL',
    'PBBANK': '1295.KL',
    'PUBLICBANK': '1295.KL',
    'TM': '4863.KL',
    'TELEKOM': '4863.KL',
    'AMWAY': '6351.KL',
    'SUNWAY': '5211.KL',
    'CIMB': '1023.KL',
    'TNB': '5347.KL',
    'TENAGA': '5347.KL',
    'IHH': '5225.KL',
    'GENTING': '3182.KL',
    'RHBBANK': '1066.KL',
    'HLBANK': '5819.KL',
    'MISC': '3816.KL',
    'PCHEM': '5183.KL',
    'PETDAG': '5681.KL',
    'PETGAS': '6033.KL',
    'MAXIS': '6012.KL',
    'AXIATA': '6888.KL',
    'SIME': '4197.KL',
    'SIMEDARBY': '4197.KL',
    'IOICORP': '1961.KL',
    'KLK': '2445.KL',
    'PPB': '4065.KL',
    'NESTLE': '4707.KL',
    'DLADY': '3026.KL',
    'HEINEKEN': '3255.KL',
    'CARLSBG': '2836.KL',
    'YTL': '4677.KL',
    'GAMUDA': '5398.KL',
    'INARI': '0166.KL',
    'FRONTKN': '0128.KL',
    'MYEG': '0138.KL',
};

// ponytail: also caches "no Bursa match" (null) so US tickers with no exchange set are searched
// once per session, not on every refresh. Setting the exchange on a record skips the search entirely.
const searchCache = new Map<string, string | null>();

const searchYahooSymbol = async (query: string): Promise<string | null> => {
    if (searchCache.has(query)) return searchCache.get(query)!;
    try {
        const yahooSearchUrl = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(query)}`;
        const proxyUrl = yahooProxy(yahooSearchUrl);
        const res = await fetch(proxyUrl);
        if (res.ok) {
            const data = await res.json();
            if (data.quotes && Array.isArray(data.quotes)) {
                const match = data.quotes.find((q: any) => q.exchange === 'KLS' || (q.symbol && q.symbol.endsWith('.KL')));
                searchCache.set(query, match?.symbol ?? null);
                if (match?.symbol) return match.symbol;
            }
        }
    } catch (e) {
        console.warn(`Yahoo Search failed for ${query}`, e);
    }
    return null;
};

const US_EXCHANGES = new Set(['NASDAQ', 'NYSE', 'AMEX']);
const SG_EXCHANGES = new Set(['SGX', 'XSES']);

const resolveYahooTicker = async (rawTicker: string, exchange?: string): Promise<string> => {
    const clean = rawTicker.trim().toUpperCase();
    const ex = exchange?.trim().toUpperCase();
    // ponytail: '.' -> '-' covers class shares (BRK.B -> BRK-B), Yahoo's only US symbol quirk we hit
    if (ex && US_EXCHANGES.has(ex)) return clean.replace('.', '-');
    if (clean.endsWith('.SI')) return clean;
    if (ex && SG_EXCHANGES.has(ex)) return `${clean}.SI`;
    if (KLSE_TICKER_MAP[clean]) {
        return KLSE_TICKER_MAP[clean];
    }
    if (clean.endsWith('.KL')) {
        return clean;
    }
    if (/^\d{4}$/.test(clean)) {
        return `${clean}.KL`;
    }
    const searched = await searchYahooSymbol(clean);
    if (searched) {
        return searched;
    }
    return clean;
};

// ponytail: reads the key directly at call time (mirrors Chatbot.tsx's process.env.API_KEY
// usage) rather than caching it, since Vite already inlines import.meta.env at build time.
const getApiKey = () => (import.meta as any).env?.VITE_TWELVEDATA_API_KEY;

// ponytail: Twelve Data free "Basic 8" plan = 8 credits/minute (1 symbol = 1 credit) and US-only,
// so it's just a backup for at most 8 US symbols Yahoo missed - no chunk loop, no 60s waits.
const TWELVE_DATA_MAX_SYMBOLS = 8;

// Fetches one batched /price request (up to TWELVE_DATA_MAX_SYMBOLS symbols) and writes
// resolved prices into `result`. Never throws; failures just leave those tickers unresolved.
const fetchTwelveDataChunk = async (symbols: PriceLookup[], apiKey: string, result: Record<string, number>) => {
    const symbolParams = symbols.map(s => (s.exchange ? `${s.ticker}:${s.exchange}` : s.ticker));
    const url = `https://api.twelvedata.com/price?symbol=${encodeURIComponent(symbolParams.join(','))}&apikey=${apiKey}`;

    try {
        const response = await fetch(url);
        if (response.ok) {
            const data = await response.json();
            // Check if Twelve Data returned a global error object (e.g. code 429 rate limit)
            if (!data.code || data.code === 200) {
                symbols.forEach((s, i) => {
                    const entry = symbols.length === 1 ? data : data[symbolParams[i]];
                    const price = entry && !entry.code ? parseFloat(entry.price) : NaN;
                    if (!isNaN(price)) result[s.ticker] = price;
                });
            } else {
                console.warn(`Twelve Data API returned code ${data.code}: ${data.message}`);
            }
        } else if (response.status === 429) {
            // ponytail: no retry here - moving on to the next chunk (or ending) is what prevents hammering the rate limit
            console.warn('Twelve Data rate limit reached (429). Keeping existing prices; will retry on next refresh.');
        } else {
            console.warn(`Twelve Data network response was not ok: ${response.status}`);
        }
    } catch (error) {
        console.error('Error fetching live prices from Twelve Data:', error);
    }
};

/**
 * Fetches current market prices: Yahoo Finance for every symbol (MY .KL, SG .SI, US) in parallel,
 * then Twelve Data as a backup for US symbols Yahoo missed.
 * Returns a map keyed by ticker (not by "ticker:exchange"). Missing/failed
 * symbols are simply absent from the result rather than throwing.
 */
export const fetchLivePrices = async (symbols: PriceLookup[]): Promise<Record<string, number>> => {
    const result: Record<string, number> = {};
    const isNonUs: Record<string, boolean> = {};

    await Promise.all(symbols.map(async (s) => {
        const yahooTicker = await resolveYahooTicker(s.ticker, s.exchange);
        isNonUs[s.ticker] = /\.(KL|SI)$/.test(yahooTicker);
        const price = await fetchLiveStockPrice(yahooTicker);
        if (price !== null && !isNaN(price)) result[s.ticker] = price;
    }));

    const apiKey = getApiKey();
    const missingUs = symbols.filter(s => result[s.ticker] === undefined && !isNonUs[s.ticker]);
    if (apiKey && missingUs.length > 0) {
        await fetchTwelveDataChunk(missingUs.slice(0, TWELVE_DATA_MAX_SYMBOLS), apiKey, result);
    }

    return result;
};
