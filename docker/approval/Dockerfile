# Existing prepared pytest image is required by exact image ID; final runtime pins this build's ID.
ARG UC03_BASE
FROM ${UC03_BASE}
USER root
RUN apk add --no-cache git && mkdir -p /opt/uc05/empty-hooks /opt/uc05/wheels
COPY build-wheels.py consequential.py /opt/uc05/
RUN python3 /opt/uc05/build-wheels.py && chmod -R a-w /opt/uc05 && git --version > /opt/uc05-git-version
USER 1000:1000
