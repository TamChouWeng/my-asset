// Our own Supabase Edge Function (supabase/functions/yahoo) - Yahoo blocks direct browser calls via CORS.
export const yahooProxy = (url: string) =>
  `https://rdcigdilbtajnvmbyrdv.supabase.co/functions/v1/yahoo?url=${encodeURIComponent(url)}`;

export const fetchLiveStockPrice = async (ticker: string): Promise<number | null> => {
  try {
    const yahooUrl = `https://query1.finance.yahoo.com/v8/finance/chart/${ticker}`;
    const proxyUrl = yahooProxy(yahooUrl);
    
    const response = await fetch(proxyUrl);
    if (!response.ok) {
      throw new Error(`Proxy network response was not ok: ${response.status}`);
    }
    
    const contents = await response.json();
    
    if (contents.chart && contents.chart.result && contents.chart.result.length > 0) {
      const result = contents.chart.result[0];
      const price = result.meta.regularMarketPrice;
      return price;
    }
    
    console.warn(`No price data found for ticker: ${ticker}`);
    return null;
  } catch (error) {
    console.error(`Error fetching live price for ${ticker}:`, error);
    return null;
  }
};
