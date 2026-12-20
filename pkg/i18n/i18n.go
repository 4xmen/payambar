package i18n

import "strings"

var translations = map[string]string{
	"invalid request":                              "درخواست نامعتبر است",
	"failed to generate token":                     "خطا در صدور توکن",
	"failed to get user":                           "خطا در دریافت اطلاعات کاربر",
	"missing authorization token":                  "توکن احراز هویت ارسال نشده است",
	"invalid token":                                "توکن نامعتبر است",
	"failed to validate user":                      "خطا در اعتبارسنجی کاربر",
	"user not found":                               "کاربر یافت نشد",
	"unauthorized":                                 "دسترسی غیرمجاز",
	"user_id query parameter required":             "شناسه کاربر الزامی است",
	"invalid user_id":                              "شناسه کاربر نامعتبر است",
	"failed to check conversation":                 "خطا در بررسی گفتگو",
	"conversation not found":                       "گفتگو یافت نشد",
	"failed to fetch messages":                     "خطا در دریافت پیام‌ها",
	"failed to scan message":                       "خطا در پردازش پیام",
	"failed to fetch conversations":                "خطا در دریافت گفتگوها",
	"failed to fetch conversation":                 "خطا در دریافت گفتگو",
	"invalid user id":                              "شناسه کاربر نامعتبر است",
	"invalid message id":                           "شناسه پیام نامعتبر است",
	"cannot mark this message":                     "امکان تغییر وضعیت این پیام وجود ندارد",
	"failed to update message":                     "خطا در به‌روزرسانی پیام",
	"message not found":                            "پیام یافت نشد",
	"failed to fetch message":                      "خطا در دریافت پیام",
	"invalid reaction":                             "واکنش نامعتبر است",
	"forbidden":                                    "دسترسی غیرمجاز است",
	"failed to update reaction":                    "خطا در ثبت واکنش",
	"can only delete own messages":                 "تنها پیام‌های خودتان قابل حذف است",
	"failed to delete message":                     "خطا در حذف پیام",
	"username required":                            "نام کاربری الزامی است",
	"failed to fetch user":                         "خطا در دریافت اطلاعات کاربر",
	"failed to fetch users":                        "خطا در دریافت فهرست کاربران",
	"cannot create conversation with yourself":     "امکان گفتگو با خودتان وجود ندارد",
	"participant not found":                        "مخاطب یافت نشد",
	"failed to create conversation":                "خطا در ایجاد گفتگو",
	"invalid conversation id":                      "شناسه گفتگو نامعتبر است",
	"failed to start transaction":                  "خطا در آغاز تراکنش",
	"not a participant":                            "شما عضو این گفتگو نیستید",
	"invalid participants":                         "اعضای گفتگو نامعتبر هستند",
	"failed to fetch files":                        "خطا در دریافت فایل‌ها",
	"failed to delete files":                       "خطا در حذف فایل‌ها",
	"failed to delete messages":                    "خطا در حذف پیام‌ها",
	"failed to delete conversation":                "خطا در حذف گفتگو",
	"failed to commit delete":                      "خطا در نهایی‌سازی حذف",
	"file is required":                             "انتخاب فایل الزامی است",
	"file too large":                               "حجم فایل بیش از حد مجاز است",
	"invalid receiver_id":                          "شناسه گیرنده نامعتبر است",
	"failed to create message":                     "خطا در ثبت پیام",
	"failed to save file":                          "خطا در ذخیره فایل",
	"failed to save file record":                   "خطا در ثبت اطلاعات فایل",
	"failed to update profile":                     "خطا در به‌روزرسانی پروفایل",
	"avatar file is required":                      "فایل تصویر پروفایل الزامی است",
	"file must be an image":                        "فایل انتخاب‌شده باید تصویر باشد",
	"avatar must be smaller than 500KB":            "حجم تصویر پروفایل باید کمتر از ۵۰۰ کیلوبایت باشد",
	"failed to save avatar":                        "خطا در ذخیره تصویر پروفایل",
	"failed to update avatar":                      "خطا در به‌روزرسانی تصویر پروفایل",
	"failed to delete conversations":               "خطا در حذف گفتگوها",
	"failed to delete user data":                   "خطا در حذف اطلاعات کاربر",
	"failed to delete user":                        "خطا در حذف حساب کاربری",
	"failed to fetch profile":                      "خطا در دریافت پروفایل",
	"websocket upgrade failed":                     "خطا در برقراری اتصال",
	"rate limiter error":                           "خطا در بررسی محدودیت درخواست‌ها",
	"rate limit exceeded":                          "تعداد درخواست‌ها بیش از حد مجاز است؛ کمی بعد تلاش کنید",
	"internal server error":                        "خطای داخلی سرور",
	"not found":                                    "یافت نشد",
	"encrypted message":                            "پیام رمزنگاری‌شده",
	"failed to read messages":                      "خطا در خواندن پیام‌ها",
	"failed to read users":                         "خطا در خواندن فهرست کاربران",
	"failed to read files":                         "خطا در خواندن فایل‌ها",
	"device_id, algorithm, public_key and key_id are required": "اطلاعات کلید دستگاه ناقص است",
	"failed to store device key":                   "خطا در ذخیره کلید دستگاه",
	"failed to fetch device keys":                  "خطا در دریافت کلیدهای دستگاه",
	"failed to scan device key":                    "خطا در پردازش کلید دستگاه",
	"failed to read device keys":                   "خطا در خواندن کلیدهای دستگاه",
	"push notifications not configured":            "اعلان‌ها روی سرور پیکربندی نشده‌اند",
	"failed to save subscription":                  "خطا در ثبت اعلان",
	"failed to remove subscription":                "خطا در حذف اعلان",
	"username must be between 3 and 32 characters": "نام کاربری باید بین ۳ تا ۳۲ نویسه باشد",
	"username can only contain letters, numbers, and underscores": "نام کاربری تنها می‌تواند شامل حروف انگلیسی، اعداد و زیرخط (_) باشد",
	"password must be at least 6 characters":                      "رمز عبور باید دست‌کم ۶ نویسه باشد",
	"username already exists":                                     "این نام کاربری پیش‌تر ثبت شده است",
	"invalid username or password":                                "نام کاربری یا رمز عبور نادرست است",
}

var prefixTranslations = map[string]string{
	"failed to hash password:":   "خطا در پردازش رمز عبور",
	"failed to register user:":   "خطا در ثبت‌نام کاربر",
	"failed to get user id:":     "خطا در دریافت شناسه کاربر",
	"failed to query user:":      "خطا در دریافت اطلاعات کاربر",
	"failed to generate token:":  "خطا در صدور توکن",
	"failed to sign token:":      "خطا در امضای توکن",
	"failed to parse token:":     "توکن نامعتبر است",
	"unexpected signing method:": "روش امضای توکن نامعتبر است",
}

func Translate(message string) string {
	if translated, ok := translations[message]; ok {
		return translated
	}
	for prefix, translated := range prefixTranslations {
		if strings.HasPrefix(message, prefix) {
			return translated
		}
	}
	return message
}
