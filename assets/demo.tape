Output assets/demo.gif
# Record with: MEMORY_DB=/tmp/beans-memory-demo.db vhs assets/demo.tape

Set Shell "bash"
Set Theme "Catppuccin Mocha"
Set FontSize 17
Set Width 1280
Set Height 320
Set Padding 18
Set WindowBar Colorful
Set BorderRadius 10
Set Margin 24
Set MarginFill "#0b1220"
Set TypingSpeed 55ms

Type "beans-memory note --title 'Provenance publish works' --body 'Signed by GitHub Actions' --type decision"
Enter
Sleep 1.2s

Type "beans-memory search provenance"
Enter
Sleep 1.8s

Type "beans-memory stats"
Enter
Sleep 3s
