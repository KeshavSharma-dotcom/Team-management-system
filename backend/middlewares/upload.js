const path = require("path")
const fs = require("fs")
const multer = require("multer")
const AppError = require("../utils/AppError")

const UPLOAD_DIR = path.join(__dirname, "..", "uploads", "profiles")
fs.mkdirSync(UPLOAD_DIR, { recursive: true })

const ALLOWED_MIME_TYPES = new Set([
    "image/jpeg",
    "image/jpg",
    "image/png",
    "image/webp",
    "image/gif"
])

const ALLOWED_EXTENSIONS = new Set([".jpeg", ".jpg", ".png", ".webp", ".gif"])

const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        fs.mkdirSync(UPLOAD_DIR, { recursive: true })
        cb(null, UPLOAD_DIR)
    },
    filename: (req, file, cb) => {
        const userId = req.user?.userId || "user"
        const ext = path.extname(file.originalname || "").toLowerCase() || ".png"
        cb(null, `${userId}-${Date.now()}${ext}`)
    }
})

const fileFilter = (req, file, cb) => {
    const ext = path.extname(file.originalname || "").toLowerCase()
    if (!ALLOWED_MIME_TYPES.has(file.mimetype) || !ALLOWED_EXTENSIONS.has(ext)) {
        return cb(new AppError("Only image files (jpeg, jpg, png, webp, gif) are allowed", 400), false)
    }
    cb(null, true)
}

const upload = multer({
    storage,
    fileFilter,
    limits: {
        fileSize: 5 * 1024 * 1024
    }
})

const uploadProfileMedia = (req, res, next) => {
    const handler = upload.fields([
        { name: "avatar", maxCount: 1 },
        { name: "banner", maxCount: 1 }
    ])

    handler(req, res, (err) => {
        if (!err) return next()
        if (err instanceof multer.MulterError) {
            if (err.code === "LIMIT_FILE_SIZE") {
                return next(new AppError("Image size must be 5MB or less", 400))
            }
            return next(new AppError(err.message || "File upload error", 400))
        }
        if (err instanceof AppError) {
            return next(err)
        }
        return next(new AppError(err.message || "Invalid file upload", 400))
    })
}

module.exports = {
    UPLOAD_DIR,
    uploadProfileMedia
}
