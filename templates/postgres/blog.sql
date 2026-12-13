-- Blog: users, posts and comments
CREATE TABLE users (
  id SERIAL PRIMARY KEY,
  username VARCHAR(50) NOT NULL UNIQUE,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE posts (
  id SERIAL PRIMARY KEY,
  author_id INT NOT NULL REFERENCES users(id),
  title VARCHAR(200) NOT NULL,
  body TEXT,
  published_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE comments (
  id SERIAL PRIMARY KEY,
  post_id INT NOT NULL REFERENCES posts(id),
  user_id INT NOT NULL REFERENCES users(id),
  body TEXT NOT NULL
);
INSERT INTO users (username) VALUES ('ada'), ('grace');
INSERT INTO posts (author_id, title, body) VALUES
  (1, 'Hello, world', 'First post on the sandbox blog.'),
  (2, 'Compilers', 'Testing is easier with a fresh database.');
INSERT INTO comments (post_id, user_id, body) VALUES (1, 2, 'Welcome!');
