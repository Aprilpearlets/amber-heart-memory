# Import memories you organized yourself

[简体中文](memory-file.md)

Prepare a UTF-8 `.md` or `.txt` file, each entry starting with a date:

```
## 2025-03-14
Xiaoyu and Ayan went to the seaside together for the first time. Before setting off, Ayan said they should watch the sunrise by the sea, but they both overslept, and by the time they got there the sun was already high. Ayan said they should come every year, to make up for that sunrise.

## 2025-05-02
Xiaoyu and Ayan had a fight. Xiaoyu had been staying up late for days to meet a deadline; Ayan kept telling her to go to sleep, she found it annoying, said something hurtful in anger and turned off her phone. The next day they talked it through and agreed never to go to bed angry.

## 未注明
Xiaoyu doesn't eat coriander or spring onions; add a note when ordering takeaway.
```

Write the date as `## 2025-03-14`. If you only remember the month or the year, write `## 2025-03` or `## 2025`; if you don't remember at all, write `## 未注明` ("not given", keep it in Chinese). The date is when it happened; the import date is never used in its place, and cards without a date show "未注明".

Write with names, not "I" or "he": the text is stored in a card, and in later recall "I" can't tell who is who. Either the names or the nicknames from Settings will do; replace Xiaoyu and Ayan in the example with your own names.

The model adds a title, summary and topics. It keeps text that already meets the card writing standard as it is, or turns scattered, casual notes into complete card text. The card details can be expanded to see the original imported text that was kept. You can ask your AI to help you organize memories from elsewhere into this format.

In the Amber Heart admin web app, go to **Settings → Import → Go to import** (设置 → 导入记忆 → 去导入), choose the self-organized memory source, upload the file, preview it, then confirm the import.

In another Amber Heart installation, you can select the entire Markdown file downloaded from **Settings → Memories → Export memories → Export as Markdown** (设置 → 记忆 → 导出记忆（含聊天原话）). The browser uploads only the memory cards. Confirming the import runs card extraction again, incurs model costs, and may produce different cards.
