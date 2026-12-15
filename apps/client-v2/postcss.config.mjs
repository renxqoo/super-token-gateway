export default {
  plugins: {
    '@tailwindcss/postcss': {},
    'postcss-pxtorem': {
      rootValue: 16,
      propList: ['*', '!initial-value'],
      selectorBlackList: [/(?:^\.|\\:)rounded-full\b/],
      minPixelValue: 2,
      unitPrecision: 6,
      mediaQuery: false,
    },
  },
};
