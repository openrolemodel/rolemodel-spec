# Rolemodel specification tasks

default:
    @just --list

# Install dependencies
install:
    npm ci

# Validate schemas and run unit tests
test:
    npm test

# Compare rendered Pkl trial documents (requires pkl CLI)
test-pkl:
    npm run test:pkl

# Compile a Rolemodel package (e.g. just compile ../my-pack yaml)
compile target format="json":
    npm run --silent compile -- --format {{format}} {{target}}

# Build a static versioned release site
site version out="dist-site" target=".":
    npm run --silent site -- --version {{version}} --out {{out}} {{target}}
