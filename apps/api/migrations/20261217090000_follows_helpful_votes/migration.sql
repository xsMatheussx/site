-- Seguir produtor + voto "útil" em avaliação.
CREATE TABLE "ProducerFollow" (
    "id" TEXT NOT NULL,
    "followerId" TEXT NOT NULL,
    "producerId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProducerFollow_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProducerFollow_followerId_producerId_key" ON "ProducerFollow"("followerId", "producerId");
CREATE INDEX "ProducerFollow_producerId_createdAt_idx" ON "ProducerFollow"("producerId", "createdAt");
CREATE INDEX "ProducerFollow_followerId_createdAt_idx" ON "ProducerFollow"("followerId", "createdAt");
ALTER TABLE "ProducerFollow" ADD CONSTRAINT "ProducerFollow_followerId_fkey" FOREIGN KEY ("followerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProducerFollow" ADD CONSTRAINT "ProducerFollow_producerId_fkey" FOREIGN KEY ("producerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ReviewHelpfulVote" (
    "id" TEXT NOT NULL,
    "reviewId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ReviewHelpfulVote_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ReviewHelpfulVote_reviewId_userId_key" ON "ReviewHelpfulVote"("reviewId", "userId");
CREATE INDEX "ReviewHelpfulVote_reviewId_createdAt_idx" ON "ReviewHelpfulVote"("reviewId", "createdAt");
CREATE INDEX "ReviewHelpfulVote_userId_createdAt_idx" ON "ReviewHelpfulVote"("userId", "createdAt");
ALTER TABLE "ReviewHelpfulVote" ADD CONSTRAINT "ReviewHelpfulVote_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "ProductReview"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ReviewHelpfulVote" ADD CONSTRAINT "ReviewHelpfulVote_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
