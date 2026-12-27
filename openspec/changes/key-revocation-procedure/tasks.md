## 1. 文書

- [ ] 1.1 `tools/auth-session/README.md` の末尾に、鍵の失効の手順と、既知の穴 B を運用で防ぐと決めたこと（#394）を書き、内容が spec の要件と合っていることを確かめる
- [ ] 1.2 `openspec validate key-revocation-procedure --strict` が通ることを確かめる

## 2. 検証

- [ ] 2.1 push 後に `gh pr checks --watch` で CI が通ることを確認する（Formal は README の変更で走る）
