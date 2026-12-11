#!/usr/bin/env bash
# AC-1: grep both repos (tracked files, without historical evidence and dist) for the topic layer
# Usage: auto-threads-grep.sh <Orkumo checkout> <agents-ui checkout>; hits only in the checks that assert absence
O=${1:?Orkumo checkout}
U=${2:?agents-ui checkout}
PAT='topicClassifier|createClassifier|AUTO_ASSIGN|threadTopics|syncPostfachTopics|readPostfachTopics|threads/assign|topics/suggestions|ops/:id/undo|assignTopic|topicSuggestion|undoTopicStep|ChatTopics|TopicChip|TopicSuggestions|ORKUMO_TOPICS|data-topic-'
for r in "$O" "$U"; do
  echo "== $(basename "$r") @ $(git -C "$r" rev-parse --short HEAD)"
  git -C "$r" grep -nE "$PAT" -- . ':(exclude)docs/nachweise' ':(exclude)dist' ':(exclude)NACHWEISE.md' ':(exclude)CHANGELOG.md' || echo "(no hits)"
done
