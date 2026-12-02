// Every Jest run (unit and e2e) talks to the noctis_test database with cheap argon2 settings.
const testDb = process.env.TEST_DATABASE_URL || 'postgresql://noctis:noctis@127.0.0.1:5442/noctis_test'
process.env.DATABASE_URL = testDb
process.env.DIRECT_URL = testDb
process.env.NODE_ENV = 'test'
process.env.JWT_SECRET = 'test-only-secret-that-is-long-enough-1234567890'
process.env.ARGON_TIME_COST = '2'
process.env.ARGON_MEMORY_COST = '4096'
// Local-mode uploads go to a temp folder, never the project's ./uploads; Cloudinary stays off unless a test sets it.
process.env.UPLOAD_DIR = require('node:path').join(require('node:os').tmpdir(), 'noctis-test-uploads')
process.env.CLOUDINARY_CLOUD_NAME = ''
process.env.CLOUDINARY_API_KEY = ''
process.env.CLOUDINARY_API_SECRET = ''
