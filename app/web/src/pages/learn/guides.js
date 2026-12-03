// The Learn guides.

export const GUIDES = [
  {
    slug: 'getting-started', title: 'Getting started with trading', level: 'Beginner', minutes: 6,
    blurb: 'What a trade is, what the numbers on Plutus mean, and your first order.',
    sections: [
      { id: 'paper', title: 'Paper money, real prices', body: [
        'Every Plutus account starts with $100,000 of paper money. Prices come from real exchanges and are checked on the server, so what you practise against is the real market, but nothing you do here can lose or win real money.',
        'That makes it the right place to make mistakes on purpose: try an order type you do not understand yet, then read what happened.',
      ] },
      { id: 'buy-sell', title: 'Buying and selling', body: [
        'Buying an asset turns cash into a position. If the price then rises, the position is worth more than you paid; if it falls, less. Selling turns the position back into cash and locks in the difference, which is your realised profit or loss.',
        'Plutus charges a 0.1% fee on every fill, like a real broker would. A buy and a sell of the same $1,000 costs about $2 in fees, so very small, very frequent trades lose money even when the price does not move.',
      ] },
      { id: 'price', title: 'Reading a quote', body: [
        'A quote shows the last price and the change over 24 hours (for stocks, since the last close). Crypto trades around the clock; US stocks move only while the market is open, 9:30 to 16:00 New York time, so a stock price on a Sunday is Friday\'s close.',
      ] },
      { id: 'first-order', title: 'Your first order', body: [
        'On Trade, pick an asset, choose Buy, enter an amount and press Review. The review shows the price, the fee and your cash afterwards. Confirm, and the server fills the order at its own price, not the one your screen showed a second earlier.',
        'Then open Portfolio: the new position, its average cost and its return since you bought are all there.',
      ], try: { label: 'Place a small order', to: '/trade?symbol=BTC' } },
    ],
  },
  {
    slug: 'reading-charts', title: 'Reading a price chart', level: 'Beginner', minutes: 7,
    blurb: 'Time ranges, trends, and what a chart can and cannot tell you.',
    sections: [
      { id: 'axes', title: 'Price against time', body: [
        'A price chart puts time along the bottom and price up the side. On Trade the dashed line is a reference: the price 24 hours ago (or the last close for stocks) on the 1D view, and the start of the range on longer views. Above the dashed line means up over that period.',
      ] },
      { id: 'ranges', title: 'Pick the range for the question', body: [
        'The same asset can look like it is falling on 1D and rising on 1Y. Neither is wrong; they answer different questions. Decide first whether you care about today, this month or this year, then pick the range.',
      ] },
      { id: 'trend', title: 'Trends and noise', body: [
        'A trend is a run of higher highs and higher lows (up) or lower highs and lower lows (down). Most short wiggles are noise. A useful habit: say out loud what the chart shows before deciding anything, for example "lower highs for two weeks".',
      ] },
      { id: 'limits', title: 'What charts do not show', body: [
        'A chart is the past. It does not know about tomorrow\'s earnings report or a regulator\'s decision. Thinking in a range of possible outcomes is a better way to plan than trusting a single line.',
      ], try: { label: 'Open a chart', to: '/trade?symbol=ETH' } },
    ],
  },
  {
    slug: 'risk-management', title: 'Risk management', level: 'Beginner', minutes: 8,
    blurb: 'Position size, stop losses, and why the worst drop matters more than the best day.',
    sections: [
      { id: 'size', title: 'Size first', body: [
        'How much you put into one trade matters more than which trade it is. A common rule is to risk no more than 1 to 2% of your account on a single idea: on $100,000, a trade where you would accept losing $1,000 to $2,000 before you get out.',
      ] },
      { id: 'stops', title: 'Stop losses and take profits', body: [
        'A stop loss sells a position if the price falls to a level you chose in advance; a take profit sells if it rises to one. Setting them when you buy means the decision is made while you are calm.',
        'On Plutus they are checked about every 30 seconds while the app is open, and the server sells only if its own price has reached your level.',
      ] },
      { id: 'drawdown', title: 'Worst drop (drawdown)', body: [
        'Your worst drop is the largest fall from a peak to a later low. A 50% drop needs a 100% gain just to get back to where you were. That is why Plutus shows the worst drop next to return everywhere, and why competitions pay a share of the prize for the best risk-adjusted return, not only the biggest one.',
      ], try: { label: 'See your worst drop', to: '/dashboard' } },
    ],
  },
  {
    slug: 'technical-analysis', title: 'Technical analysis fundamentals', level: 'Intermediate', minutes: 9,
    blurb: 'Support, resistance, moving averages and volume, and their limits.',
    sections: [
      { id: 'support', title: 'Support and resistance', body: [
        'Support is a price where buyers have repeatedly stepped in; resistance is where sellers have. They are zones, not exact lines, and once broken they often swap roles.',
      ] },
      { id: 'averages', title: 'Moving averages', body: [
        'A moving average smooths the price over a window, for example the last 50 days. Price above a rising average is a common definition of an uptrend. Averages lag by design: they confirm a move after it has started.',
      ] },
      { id: 'volume', title: 'Volume', body: [
        'Volume is how much traded. A move on high volume has more participants behind it than the same move on thin volume. Markets lists 24-hour volume for each asset.',
      ] },
      { id: 'evidence', title: 'Treat it as evidence, not proof', body: [
        'Every pattern fails some of the time. Write down what would prove you wrong before you trade, and size the trade so being wrong is affordable.',
      ], try: { label: 'Compare assets on Markets', to: '/markets' } },
    ],
  },
  {
    slug: 'diversification', title: 'Portfolio diversification', level: 'Intermediate', minutes: 6,
    blurb: 'Why owning different things lowers risk, and when it does not.',
    sections: [
      { id: 'why', title: 'Why spread out', body: [
        'If everything you own falls for the same reason, you are not diversified, however many symbols you hold. Diversification means owning things that do not all move together.',
      ] },
      { id: 'correlation', title: 'Correlation', body: [
        'Most coins tend to rise and fall with Bitcoin, so eight coins are closer to one bet than eight. Stocks from different industries, or a mix of stocks and crypto, usually move together less.',
      ] },
      { id: 'weights', title: 'Check your weights', body: [
        'Portfolio shows what share of your total each holding is. If one position is half your portfolio, its bad day is your bad day.',
      ], try: { label: 'Look at your weights', to: '/dashboard' } },
    ],
  },
  {
    slug: 'market-psychology', title: 'Market psychology', level: 'Intermediate', minutes: 6,
    blurb: 'Fear, greed, and the habits that protect you from both.',
    sections: [
      { id: 'loss', title: 'Losses feel bigger', body: [
        'People feel a loss about twice as strongly as an equal gain. That leads to holding losing positions too long (hoping to get back to even) and selling winners too early.',
      ] },
      { id: 'herd', title: 'The crowd', body: [
        'When everyone on the Hub is bullish, the good news is probably already in the price. Agreement is information about other people, not about the future.',
      ] },
      { id: 'journal', title: 'Keep a record', body: [
        'Write down why you entered each trade. Bull and bear posts on the Hub do this for you: your profile shows how many of your calls were right after a day or more.',
      ], try: { label: 'Make a call on the Hub', to: '/hub' } },
    ],
  },
  {
    slug: 'advanced-techniques', title: 'Advanced trading techniques', level: 'Advanced', minutes: 8,
    blurb: 'Order types, scaling in and out, and testing an idea under pressure.',
    sections: [
      { id: 'orders', title: 'Limit and stop orders', body: [
        'A limit buy fills only at or below your price; a stop buy fills only once the price has risen to yours. On Plutus these do not wait on a book yet: if the price is not there when you submit, the order is refused, and the reason is shown.',
      ] },
      { id: 'scaling', title: 'Scaling in and out', body: [
        'Instead of one large order, enter in parts as the idea proves itself, and take profit in parts. It lowers the cost of being early and keeps some of the position for a bigger move. Remember each part pays its own fee.',
      ] },
      { id: 'pressure', title: 'Test it under pressure', body: [
        'A strategy that works on a calm week may fail in a fast market. A 15-minute sprint on Compete is a quick way to test one idea against other traders with real prices, and a duel puts it against one opponent.',
      ], try: { label: 'Join a 15-minute sprint', to: '/compete' } },
    ],
  },
];

export const GLOSSARY = [
  ['Ask / bid', 'The lowest price a seller will accept and the highest a buyer will pay.'],
  ['Average cost', 'What you paid per unit across all your buys of an asset, fees included.'],
  ['Drawdown (worst drop)', 'The largest fall from a peak to a later low, as a percent of the peak.'],
  ['Fee', 'What each fill costs. Plutus charges 0.1% of the order value.'],
  ['Fill', 'An order that was executed: the trade happened at the stated price.'],
  ['Limit order', 'An order that only fills at your price or better.'],
  ['Market order', 'An order that fills now at the current price.'],
  ['Position', 'What you hold of one asset.'],
  ['Realised P&L', 'Profit or loss locked in by selling.'],
  ['Stop loss', 'An instruction to sell if the price falls to a level you set.'],
  ['Take profit', 'An instruction to sell if the price rises to a level you set.'],
  ['Unrealised P&L', 'Profit or loss on positions you still hold, at today\'s price.'],
  ['Volatility', 'How much a price moves around. High volatility means bigger swings both ways.'],
  ['Volume', 'How much of an asset traded in a period.'],
];
