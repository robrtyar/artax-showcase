-- CreateTable
CREATE TABLE "web_login_codes" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "usedAt" TIMESTAMP(3),
    "ip" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "web_login_codes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "web_login_codes_userId_createdAt_idx" ON "web_login_codes"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "web_login_codes_ip_createdAt_idx" ON "web_login_codes"("ip", "createdAt");

-- AddForeignKey
ALTER TABLE "web_login_codes" ADD CONSTRAINT "web_login_codes_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
