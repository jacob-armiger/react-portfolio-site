import Papa from "papaparse";
import fs from "fs";

let file = fs.createReadStream('books.csv')
// console.log(file)

Papa.parse(file, {
    header:true,
    transformHeader: (h) => {
        // rename Book Id to id for Astro file loader
        return h == "Book Id" ? "id" : h;
    },
    complete: (results) => {
        results.data = results.data.filter((book) => {
            return book["Exclusive Shelf"] != "to-read"
        })

        for(const book of results.data) {
            // Goodreads exports an unrated book as 0.
            if (book["My Rating"] === "0") book["My Rating"] = ""
            book["My Review"] = book["My Review"].replaceAll("<br/>", "\n").trim()
        }

        fs.writeFileSync("../src/assets/books.json", JSON.stringify(results.data, null, 4))
    },
})

file.on('end', () => {
    file.close();
});
