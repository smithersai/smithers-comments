import CommentsFormal

def main : IO Unit := do
  let input ← IO.getStdin
  repeat
    let line ← input.getLine
    if line.isEmpty then break
    let path := (line.trimAscii.toString.splitOn " ").filterMap String.toNat?
    IO.println (CommentsFormal.safeRelative (path.map Char.ofNat))
