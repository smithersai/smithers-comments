// Independent judge for Go: same go/scanner tokens (inserted semicolons included), same directives and cgo preamble.
package main

import (
	"encoding/json"
	"go/ast"
	"go/parser"
	"go/scanner"
	"go/token"
	"os"
	"strings"
)

func tokens(src []byte) (string, bool) {
	fset := token.NewFileSet()
	file := fset.AddFile("a.go", -1, len(src))
	var s scanner.Scanner
	s.Init(file, src, func(token.Position, string) {}, 0)
	var b strings.Builder
	for {
		_, tok, lit := s.Scan()
		if tok == token.EOF {
			break
		}
		if tok == token.SEMICOLON {
			lit = ""
		}
		b.WriteString(tok.String() + "\x00" + lit + "\x01")
	}
	f, err := parser.ParseFile(token.NewFileSet(), "a.go", src, parser.ParseComments)
	if err != nil {
		return b.String(), false
	}
	for _, g := range f.Comments {
		for _, c := range g.List {
			if strings.HasPrefix(c.Text, "//go:") || strings.HasPrefix(c.Text, "// +build") || strings.HasPrefix(c.Text, "//export ") {
				b.WriteString(c.Text + "\x01")
			}
		}
	}
	for _, d := range f.Decls {
		if g, ok := d.(*ast.GenDecl); ok && g.Tok == token.IMPORT {
			for _, sp := range g.Specs {
				if im := sp.(*ast.ImportSpec); im.Path.Value == `"C"` {
					b.WriteString("cgo:" + g.Doc.Text() + im.Doc.Text())
				}
			}
		}
	}
	return b.String(), true
}

func main() {
	var pairs [][2]string
	if err := json.NewDecoder(os.Stdin).Decode(&pairs); err != nil {
		panic(err)
	}
	out := make([][2]bool, len(pairs))
	for i, p := range pairs {
		a, ok := tokens([]byte(p[0]))
		b, okB := tokens([]byte(p[1]))
		out[i] = [2]bool{ok, ok == okB && a == b}
	}
	json.NewEncoder(os.Stdout).Encode(out)
}
