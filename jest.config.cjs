module.exports = {
  testEnvironment: 'jsdom',
  rootDir: '.',
  testMatch: ['<rootDir>/jest/**/*.test.{js,jsx}'],
  moduleDirectories: ['node_modules', '<rootDir>/client/node_modules'],
  setupFilesAfterEnv: ['<rootDir>/jest/setupTests.js'],
  transform: {
    '^.+\\.[jt]sx?$': 'babel-jest'
  },
  transformIgnorePatterns: [
    'node_modules/(?!(lucide-react)/)'
  ],
  moduleNameMapper: {
    '^react$': '<rootDir>/client/node_modules/react',
    '^react/(.*)$': '<rootDir>/client/node_modules/react/$1',
    '^react-dom$': '<rootDir>/client/node_modules/react-dom',
    '^react-dom/(.*)$': '<rootDir>/client/node_modules/react-dom/$1',
    '\\.(css|less|scss|sass)$': 'identity-obj-proxy',
    '\\.(jpg|jpeg|png|gif|webp|svg|woff|woff2|ttf|eot)$': '<rootDir>/jest/mocks/fileMock.js'
  },
  collectCoverageFrom: [
    'client/src/pages/AuthPage.jsx',
    'client/src/context/AuthContext.jsx',
    'client/src/services/authService.js',
    'server/middleware/auth.js'
  ],
  coverageDirectory: '<rootDir>/coverage',
  clearMocks: true
};
